import { legalBlocks } from "@/lib/legal-api";

/** An ISP's plain-text terms or privacy policy: # lines become headings. Rendered as text only. */
export function LegalText({ text }: { text: string }) {
  return (
    <div className="space-y-3 text-sm leading-relaxed">
      {legalBlocks(text).map((b, i) =>
        b.kind === "h" ? (
          <h3 key={i} className="pt-2 text-base font-semibold">{b.text}</h3>
        ) : (
          <p key={i} className="whitespace-pre-line">{b.text}</p>
        ),
      )}
    </div>
  );
}
