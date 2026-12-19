import { describe, expect, it } from "vitest";
import { EMBED_PLATFORMS, developerMessage, type EmbedTarget } from "./embed-snippets";

const t = (kind: EmbedTarget["kind"], label = ""): EmbedTarget => ({
  scriptUrl: "https://api.netport.test/public/embed/acme.js",
  installUrl: "https://acme.netport.test/install",
  kind,
  label,
});
const all = (id: string, x: EmbedTarget) =>
  EMBED_PLATFORMS.find((p) => p.id === id)!
    .files(x)
    .map((f) => f.code)
    .join("\n");

describe("website install code", () => {
  it("has unique languages, each with steps and the right address", () => {
    expect(new Set(EMBED_PLATFORMS.map((p) => p.id)).size).toBe(EMBED_PLATFORMS.length);
    for (const p of EMBED_PLATFORMS) {
      for (const kind of ["banner", "button"] as const) {
        const x = t(kind);
        expect(p.steps(kind).length, p.id).toBeGreaterThan(0);
        expect(all(p.id, x), p.id).toContain(p.id === "link" ? x.installUrl : x.scriptUrl);
      }
    }
  });

  it("only the button version asks for a button, and has a place for it", () => {
    for (const p of EMBED_PLATFORMS.filter((x) => x.id !== "link")) {
      expect(all(p.id, t("banner")), p.id).not.toMatch(/data-mode|dataset\.mode|data-netport-install/);
      expect(all(p.id, t("button")), p.id).toMatch(/data-mode|dataset\.mode/);
      expect(all(p.id, t("button")), p.id).toContain("data-netport-install");
    }
  });

  it("escapes the button words", () => {
    const x = t("button", `Bob's "app" <b>`);
    expect(all("html", x)).toContain('data-label="Bob\'s &quot;app&quot; &lt;b&gt;"');
    expect(all("wordpress", x)).toContain("Bob\\'s");
    expect(all("link", x)).not.toContain("<b>");
  });

  it("gives JavaScript that parses", () => {
    const gtm = all("gtm", t("button")).split("</script>")[0].replace("<script>", "");
    expect(() => new Function(gtm)).not.toThrow();
  });

  it("puts it all in one message for a web developer", () => {
    const m = developerMessage(EMBED_PLATFORMS[0], t("button"), "Acme Net");
    expect(m).toContain("Acme Net");
    expect(m).toContain("allow https://api.netport.test in script-src");
    expect(m).toContain("https://acme.netport.test/install");
  });
});
