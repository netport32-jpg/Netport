import { Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { conflict, notFound } from '../common/errors';
import { DatabaseService } from '../database/database.service';
import { customers, tenantLegal } from '../database/schema';

/** The documents an ISP can publish. Terms and privacy came first; customers accept only the terms. */
export const LEGAL_DOCS = ['terms', 'privacy', 'refunds', 'complaints', 'outageCredit'] as const;
export type LegalDoc = (typeof LEGAL_DOCS)[number];

export interface LegalDocs extends Record<LegalDoc, string> {
  version: number;
  requireAcceptance: boolean;
  publishedAt: string | null;
}

export interface LegalSummary {
  hasTerms: boolean;
  hasPrivacy: boolean;
  hasRefunds: boolean;
  hasComplaints: boolean;
  hasOutageCredit: boolean;
  version: number;
  requireAcceptance: boolean;
}

/** Strips control characters and tidies whitespace. The text is always rendered as plain text, never HTML. */
export function cleanLegalText(s: string | null | undefined): string | null {
  if (s == null) return null;
  const t = s
    .replace(/\r\n?/g, '\n')
    // eslint-disable-next-line no-control-regex
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{4,}/g, '\n\n\n')
    .trim();
  return t || null;
}

/** Ready drafts mark what only the ISP knows as "[fill in: …]". Such a text is not finished, so it is never published. */
export const blanksIn = (text: string | null): number => text?.match(/\[fill in\b/gi)?.length ?? 0;

/** The ISP's own terms of service and policies, and its subscribers' acceptance of them. */
@Injectable()
export class LegalService {
  constructor(private readonly db: DatabaseService) {}

  async get(tenantId: string): Promise<LegalDocs> {
    const [l] = await this.db.withTenant(tenantId, (tx) => tx.select().from(tenantLegal).where(eq(tenantLegal.tenantId, tenantId)));
    return {
      terms: l?.terms ?? '',
      privacy: l?.privacy ?? '',
      refunds: l?.refunds ?? '',
      complaints: l?.complaints ?? '',
      outageCredit: l?.outageCredit ?? '',
      version: l?.version ?? 0,
      requireAcceptance: !!l?.requireAcceptance && (l.version ?? 0) > 0 && !!l.terms,
      publishedAt: l?.publishedAt?.toISOString() ?? null,
    };
  }

  async summary(tenantId: string): Promise<LegalSummary> {
    const [l] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({
          hasTerms: sql<boolean>`coalesce(length(${tenantLegal.terms}), 0) > 0`,
          hasPrivacy: sql<boolean>`coalesce(length(${tenantLegal.privacy}), 0) > 0`,
          hasRefunds: sql<boolean>`coalesce(length(${tenantLegal.refunds}), 0) > 0`,
          hasComplaints: sql<boolean>`coalesce(length(${tenantLegal.complaints}), 0) > 0`,
          hasOutageCredit: sql<boolean>`coalesce(length(${tenantLegal.outageCredit}), 0) > 0`,
          version: tenantLegal.version,
          requireAcceptance: tenantLegal.requireAcceptance,
        })
        .from(tenantLegal)
        .where(eq(tenantLegal.tenantId, tenantId)),
    );
    if (!l) return { hasTerms: false, hasPrivacy: false, hasRefunds: false, hasComplaints: false, hasOutageCredit: false, version: 0, requireAcceptance: false };
    return { ...l, requireAcceptance: l.requireAcceptance && l.hasTerms && l.version > 0 };
  }

  /**
   * Save the documents. `publish` makes this the new version: when acceptance is required every
   * subscriber is asked again. Saving without publishing fixes typos without re-asking anyone.
   */
  async update(tenantId: string, b: Partial<Record<LegalDoc, string | null>> & { requireAcceptance?: boolean; publish?: boolean }): Promise<LegalDocs> {
    await this.db.withTenant(tenantId, async (tx) => {
      const [cur] = await tx.select().from(tenantLegal).where(eq(tenantLegal.tenantId, tenantId)).for('update');
      const text = (d: LegalDoc) => (b[d] !== undefined ? cleanLegalText(b[d]) : (cur?.[d] ?? null));
      const docs = { terms: text('terms'), privacy: text('privacy'), refunds: text('refunds'), complaints: text('complaints'), outageCredit: text('outageCredit') };
      const blanks = LEGAL_DOCS.reduce((n, d) => n + blanksIn(docs[d]), 0);
      if (blanks) throw conflict('LEGAL_BLANKS_LEFT', `${blanks === 1 ? 'One place still says' : `${blanks} places still say`} [fill in …]. Write your own details there first.`);
      const { terms } = docs;
      const requireAcceptance = b.requireAcceptance ?? cur?.requireAcceptance ?? false;
      if (requireAcceptance && !terms) throw conflict('TERMS_EMPTY', 'Write your terms before asking customers to accept them');
      // The first save with text is version 1, so acceptance has something to point at.
      const publish = !!b.publish || ((cur?.version ?? 0) === 0 && LEGAL_DOCS.some((d) => docs[d]));
      const version = (cur?.version ?? 0) + (publish ? 1 : 0);
      const values = { ...docs, requireAcceptance, version, ...(publish ? { publishedAt: new Date() } : {}) };
      if (cur) await tx.update(tenantLegal).set(values).where(eq(tenantLegal.tenantId, tenantId));
      else await tx.insert(tenantLegal).values({ tenantId, ...values });
    });
    return this.get(tenantId);
  }

  /** What the signed-in subscriber still has to accept, if anything. */
  async statusFor(tenantId: string, customerId: string) {
    const docs = await this.get(tenantId);
    const legal = { hasTerms: !!docs.terms, hasPrivacy: !!docs.privacy, version: docs.version, requireAcceptance: docs.requireAcceptance };
    const [c] = await this.db.withTenant(tenantId, (tx) =>
      tx
        .select({ v: customers.termsVersionAccepted, at: customers.termsAcceptedAt })
        .from(customers)
        .where(eq(customers.id, customerId)),
    );
    if (!c) throw notFound('Account', 'ACCOUNT_NOT_FOUND');
    return {
      ...legal,
      acceptedVersion: c.v,
      acceptedAt: c.at?.toISOString() ?? null,
      mustAccept: legal.requireAcceptance && c.v < legal.version,
      terms: docs.terms,
      privacy: docs.privacy,
    };
  }

  /** Records acceptance of the exact version the subscriber was shown (stale tabs are refused). */
  async accept(tenantId: string, customerId: string, version: number) {
    const legal = await this.summary(tenantId);
    if (version !== legal.version || version < 1) throw conflict('TERMS_CHANGED', 'The terms have just been updated. Read the new version and accept again.');
    await this.db.withTenant(tenantId, (tx) =>
      tx.update(customers).set({ termsVersionAccepted: version, termsAcceptedAt: new Date() }).where(eq(customers.id, customerId)),
    );
    return this.statusFor(tenantId, customerId);
  }
}
