import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { notFound, unprocessable } from '../common/errors';
import { DatabaseService, type Tx } from '../database/database.service';
import { assistantKnowledgeChunks, assistantKnowledgeSources, type KnowledgeKind } from '../database/schema';
import { chunkText, cleanText, extractDocument, fetchPage, KnowledgeError } from './knowledge-extract';

/** Per ISP. Enough for a full price list, FAQ, coverage list and terms many times over. */
const MAX_SOURCES = 60;
const MAX_TOTAL_CHARS = 2_000_000;
const SEARCH_HITS = 4;

type SourceRow = typeof assistantKnowledgeSources.$inferSelect;

const dto = (s: SourceRow) => ({
  id: s.id,
  kind: s.kind,
  title: s.title,
  url: s.url,
  status: s.status,
  error: s.error,
  chars: s.chars,
  refreshedAt: s.refreshedAt?.toISOString() ?? null,
  createdAt: s.createdAt.toISOString(),
});

/**
 * What the assistant knows about the ISP (§19 knowledge): pasted text, uploaded documents and
 * web pages, split into pieces and searched with Postgres full-text search by the
 * `search_knowledge` tool. Everything runs under the tenant's RLS scope.
 */
@Injectable()
export class KnowledgeService {
  constructor(private readonly db: DatabaseService) {}

  list(tenantId: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const rows = await tx.select().from(assistantKnowledgeSources).orderBy(desc(assistantKnowledgeSources.createdAt));
      return { sources: rows.map(dto), totalChars: rows.reduce((n, r) => n + r.chars, 0), maxChars: MAX_TOTAL_CHARS };
    });
  }

  async addText(tenantId: string, staffId: string, title: string, body: string) {
    const text = cleanText(body);
    if (text.length < 20) throw unprocessable('KNOWLEDGE_TOO_SHORT', 'Write at least a sentence or two');
    return this.save(tenantId, staffId, { kind: 'text', title, url: null }, text);
  }

  async addFile(tenantId: string, staffId: string, fileName: string, buf: Buffer) {
    const text = await this.wrap(() => extractDocument(fileName, buf));
    const title = fileName.replace(/\.[a-z0-9]{1,5}$/i, '').slice(0, 120) || 'Document';
    return this.save(tenantId, staffId, { kind: 'file', title, url: null }, text);
  }

  async addUrl(tenantId: string, staffId: string, url: string) {
    const page = await this.wrap(() => fetchPage(url));
    return this.save(tenantId, staffId, { kind: 'url', title: page.title.slice(0, 120), url: page.url }, page.text);
  }

  /** Read a web page again (prices change). Text and files are edited by replacing them. */
  async refresh(tenantId: string, id: string) {
    const src = await this.db.withTenant(tenantId, (tx) => this.load(tx, id));
    if (src.kind !== 'url' || !src.url) throw unprocessable('KNOWLEDGE_NOT_A_PAGE', 'Only web pages can be refreshed');
    let text: string;
    try {
      text = (await fetchPage(src.url)).text;
    } catch (err) {
      const message = err instanceof KnowledgeError ? err.message : 'We could not reach that page';
      await this.db.withTenant(tenantId, (tx) => tx.update(assistantKnowledgeSources).set({ status: 'failed', error: message }).where(eq(assistantKnowledgeSources.id, id)));
      throw unprocessable('KNOWLEDGE_FETCH_FAILED', message);
    }
    return this.db.withTenant(tenantId, async (tx) => {
      await this.assertRoom(tx, text.length - src.chars);
      await this.replaceChunks(tx, tenantId, id, text);
      const [row] = await tx
        .update(assistantKnowledgeSources)
        .set({ status: 'ready', error: null, chars: text.length, refreshedAt: new Date() })
        .where(eq(assistantKnowledgeSources.id, id))
        .returning();
      return dto(row);
    });
  }

  remove(tenantId: string, id: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      await this.load(tx, id);
      await tx.delete(assistantKnowledgeSources).where(eq(assistantKnowledgeSources.id, id));
      return { ok: true };
    });
  }

  /** The tool's search: any of the question's words, best pieces first. */
  async search(tenantId: string, query: string) {
    const q = query.trim().slice(0, 300);
    if (!q) return [];
    return this.db.withTenant(tenantId, async (tx) => {
      const tsq = sql`to_tsquery('english', array_to_string(array(select quote_literal(l) from unnest(tsvector_to_array(to_tsvector('english', ${q}))) l), ' | '))`;
      const rows = await tx
        .select({ title: assistantKnowledgeSources.title, url: assistantKnowledgeSources.url, content: assistantKnowledgeChunks.content })
        .from(assistantKnowledgeChunks)
        .innerJoin(assistantKnowledgeSources, eq(assistantKnowledgeSources.id, assistantKnowledgeChunks.sourceId))
        .where(and(eq(assistantKnowledgeSources.status, 'ready'), sql`to_tsvector('english', ${assistantKnowledgeChunks.content}) @@ ${tsq}`))
        .orderBy(sql`ts_rank(to_tsvector('english', ${assistantKnowledgeChunks.content}), ${tsq}) desc`, asc(assistantKnowledgeChunks.seq))
        .limit(SEARCH_HITS);
      return rows;
    });
  }

  // ---------------------------------------------------------------- internals

  private async wrap<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof KnowledgeError) throw unprocessable('KNOWLEDGE_UNREADABLE', err.message);
      throw err;
    }
  }

  private async save(tenantId: string, staffId: string, meta: { kind: KnowledgeKind; title: string; url: string | null }, text: string) {
    return this.db.withTenant(tenantId, async (tx) => {
      const [{ n }] = await tx.select({ n: sql<number>`count(*)::int` }).from(assistantKnowledgeSources);
      if (n >= MAX_SOURCES) throw unprocessable('KNOWLEDGE_FULL', `You can keep up to ${MAX_SOURCES} items. Remove an old one first.`);
      await this.assertRoom(tx, text.length);
      const [row] = await tx
        .insert(assistantKnowledgeSources)
        .values({ tenantId, kind: meta.kind, title: meta.title.trim() || 'Untitled', url: meta.url, chars: text.length, createdById: staffId, refreshedAt: new Date() })
        .returning();
      await this.replaceChunks(tx, tenantId, row.id, text);
      return dto(row);
    });
  }

  private async assertRoom(tx: Tx, extra: number) {
    const [{ total }] = await tx.select({ total: sql<number>`coalesce(sum(${assistantKnowledgeSources.chars}), 0)::int` }).from(assistantKnowledgeSources);
    if (total + extra > MAX_TOTAL_CHARS) throw unprocessable('KNOWLEDGE_FULL', 'The assistant’s knowledge is full. Remove something you no longer need.');
  }

  private async replaceChunks(tx: Tx, tenantId: string, sourceId: string, text: string) {
    await tx.delete(assistantKnowledgeChunks).where(eq(assistantKnowledgeChunks.sourceId, sourceId));
    const chunks = chunkText(text);
    for (let i = 0; i < chunks.length; i += 200) {
      await tx.insert(assistantKnowledgeChunks).values(chunks.slice(i, i + 200).map((content, j) => ({ tenantId, sourceId, seq: i + j, content })));
    }
  }

  private async load(tx: Tx, id: string): Promise<SourceRow> {
    const [row] = await tx.select().from(assistantKnowledgeSources).where(eq(assistantKnowledgeSources.id, id));
    if (!row) throw notFound('Knowledge item', 'KNOWLEDGE_NOT_FOUND');
    return row;
  }
}
