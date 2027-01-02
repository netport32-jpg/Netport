import { GuideLink } from "./SectionHeader";
import { useEffect, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Loader2, Type } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { adminApi } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { BRAND_FONTS, applyBrandFonts, isBrandFont, loadBrandFont, type BrandFontId } from "@/lib/brand-fonts";

/** Settings → Business & brand: the fonts customers see in the portal and app (and staff in the console). */
export function BrandFontsSection({ heading, body }: { heading?: string; body?: string }) {
  const qc = useQueryClient();
  const [h, setH] = useState<BrandFontId>(isBrandFont(heading) ? heading : "archivo");
  const [b, setB] = useState<BrandFontId>(isBrandFont(body) ? body : "archivo");
  const [families, setFamilies] = useState<{ h: string; b: string }>({ h: BRAND_FONTS.archivo.family, b: BRAND_FONTS.archivo.family });

  // Load the picked fonts for the preview only; the rest of the page keeps the saved fonts.
  useEffect(() => {
    let live = true;
    void Promise.all([loadBrandFont(h), loadBrandFont(b)]).then(([hf, bf]) => {
      if (live) setFamilies({ h: hf ?? BRAND_FONTS.archivo.family, b: bf ?? BRAND_FONTS.archivo.family });
    });
    return () => {
      live = false;
    };
  }, [h, b]);

  const save = useMutation({
    mutationFn: () => adminApi.updateSettings({ fontHeading: h === "archivo" ? "" : h, fontBody: b === "archivo" ? "" : b }),
    onSuccess: (next) => {
      toast.success("Fonts saved");
      void applyBrandFonts({ heading: next.fontHeading, body: next.fontBody });
      void qc.invalidateQueries({ queryKey: ["admin", "settings"] });
      void qc.invalidateQueries({ queryKey: ["tenant", "branding"] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const dirty = h !== (isBrandFont(heading) ? heading : "archivo") || b !== (isBrandFont(body) ? body : "archivo");

  const select = (id: string, value: BrandFontId, set: (v: BrandFontId) => void) => (
    <select id={id} className="block h-9 w-full rounded-md border border-input bg-background px-3 text-sm" value={value} onChange={(e) => set(e.target.value as BrandFontId)}>
      {(Object.keys(BRAND_FONTS) as BrandFontId[]).map((k) => (
        <option key={k} value={k}>{BRAND_FONTS[k].label}</option>
      ))}
    </select>
  );

  return (
    <article className="rounded-xl border border-border bg-card p-6 shadow-xs">
      <header className="mb-4 flex items-start gap-3">
        <Type className="mt-0.5 h-5 w-5 text-muted-foreground" aria-hidden />
        <div>
          <h2 className="text-base font-semibold">Fonts</h2>
          <p className="text-sm text-muted-foreground">Used in your customer portal, app and this console. Fonts load from NetPort, so pages stay fast.</p>
          <GuideLink guide="fonts" about="Fonts" className="mt-1" />
        </div>
      </header>
      <div className="grid gap-4 sm:grid-cols-2">
        <div>
          <Label htmlFor="font-heading">Headings</Label>
          {select("font-heading", h, setH)}
        </div>
        <div>
          <Label htmlFor="font-body">Text</Label>
          {select("font-body", b, setB)}
        </div>
      </div>
      <div className="mt-4 rounded-lg border border-dashed border-border p-4" aria-label="Font preview">
        <p className="text-xl font-semibold" style={{ fontFamily: families.h }}>Fast fibre for your home</p>
        <p className="mt-1 text-sm" style={{ fontFamily: families.b }}>
          Your package renews on 1 March. Pay KES 2,500 with M-Pesa to stay connected. 0123456789
        </p>
      </div>
      <div className="mt-4 flex justify-end">
        <Button onClick={() => save.mutate()} disabled={!dirty || save.isPending}>
          {save.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}Save fonts
        </Button>
      </div>
    </article>
  );
}
