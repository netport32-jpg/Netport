import { api } from "@/lib/api";
import type { LegalDocKey } from "@/lib/isp-policy-drafts";

export interface LegalDocs extends Record<LegalDocKey, string> {
  version: number;
  requireAcceptance: boolean;
  publishedAt: string | null;
}

export interface TermsStatus {
  hasTerms: boolean;
  hasPrivacy: boolean;
  version: number;
  requireAcceptance: boolean;
  acceptedVersion: number;
  acceptedAt: string | null;
  mustAccept: boolean;
  terms: string;
  privacy: string;
}

export const legalApi = {
  publicGet: () => api.get<LegalDocs & { ispName: string }>("/public/legal"),
  adminGet: () => api.get<LegalDocs>("/tenant/legal"),
  adminSave: (b: Record<LegalDocKey, string> & { requireAcceptance: boolean; publish: boolean }) => api.put<LegalDocs>("/tenant/legal", b),
  myStatus: () => api.get<TermsStatus>("/me/terms"),
  accept: (version: number) => api.post<TermsStatus>("/me/terms/accept", { version }),
};

export type LegalBlock = { kind: "h"; text: string } | { kind: "p"; text: string };

/** Plain text into headings and paragraphs; rendered as text nodes, never HTML. */
export function legalBlocks(text: string): LegalBlock[] {
  const out: LegalBlock[] = [];
  for (const chunk of text.replace(/\r\n?/g, "\n").split(/\n{2,}/)) {
    const lines = chunk.split("\n");
    let para: string[] = [];
    const flush = () => {
      if (para.length) out.push({ kind: "p", text: para.join("\n") });
      para = [];
    };
    for (const line of lines) {
      const m = /^#{1,3}\s+(.+)$/.exec(line.trim());
      if (m) {
        flush();
        out.push({ kind: "h", text: m[1].trim() });
      } else if (line.trim()) para.push(line);
    }
    flush();
  }
  return out;
}
