import { useState } from "react";
import { ArrowDown, ArrowUp, AlertTriangle, Laptop, Smartphone, Tablet } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { contrast } from "@/portal/render";
import type { BlockId, Lang, PortalConfig, PortalTheme, PortalTexts } from "@/portal/types";
import type { PortalTemplate } from "@/lib/hotspot-api";
import { PortalPreview, type PreviewDevice } from "./PortalPreview";

const BLOCK_LABEL: Record<BlockId, { label: string; hint: string }> = {
  promo: { label: "Promo banner", hint: "Your promo line, if you wrote one." },
  packages: { label: "Packages", hint: "Always shown." },
  access_code: { label: "Wi-Fi voucher", hint: "“Have a voucher?” for printed or SMS access codes." },
  voucher: { label: "Promo code box", hint: "Discount codes from Vouchers." },
  already_paid: { label: "Already paid?", hint: "Log in by SMS code on a new phone." },
  support: { label: "Support", hint: "Call and WhatsApp buttons from Branding." },
  terms: { label: "Terms link", hint: "Needs a terms URL." },
};
const COLOR_LABEL: Record<keyof PortalTheme["colors"], string> = {
  primary: "Buttons & accents",
  background: "Page background",
  surface: "Cards",
  text: "Text",
  muted: "Secondary text",
};
const TEXT_LIMIT: Record<keyof PortalTexts, number> = { headline: 60, subline: 140, promo: 160, supportNote: 120 };
const MIN_CONTRAST = 4.5;
const https = (v: string) => !v || /^https:\/\/\S+$/.test(v);

/** Problems the server would refuse, shown before saving (same rules as portal-theme.ts). */
export function themeProblems(t: PortalTheme): string[] {
  const out: string[] = [];
  if (contrast(t.colors.text, t.colors.background) < MIN_CONTRAST) out.push("Text is hard to read on the page background.");
  if (contrast(t.colors.text, t.colors.surface) < MIN_CONTRAST) out.push("Text is hard to read on cards.");
  for (const [k, v] of [["Logo", t.logoUrl], ["Background image", t.backgroundImageUrl], ["Terms link", t.termsUrl]] as const) {
    if (v && !https(v)) out.push(`${k} must be an https:// link.`);
  }
  for (const lang of ["en", "sw"] as const) {
    if (!t.texts[lang].headline.trim()) out.push(`Add a ${lang === "en" ? "English" : "Swahili"} headline.`);
  }
  return out;
}

const DEVICES: { id: PreviewDevice; icon: typeof Smartphone; label: string }[] = [
  { id: "phone", icon: Smartphone, label: "Phone" },
  { id: "tablet", icon: Tablet, label: "Tablet" },
  { id: "laptop", icon: Laptop, label: "Laptop" },
];

export function ThemeEditor({ name, theme, templates, isp, packages, onChange, onNameChange }: {
  name: string;
  theme: PortalTheme;
  templates: PortalTemplate[];
  isp: PortalConfig["isp"];
  packages: PortalConfig["packages"];
  onChange: (t: PortalTheme) => void;
  onNameChange: (n: string) => void;
}) {
  const [device, setDevice] = useState<PreviewDevice>("phone");
  const [lang, setLang] = useState<Lang>(theme.defaultLanguage);
  const set = <K extends keyof PortalTheme>(k: K, v: PortalTheme[K]) => onChange({ ...theme, [k]: v });
  const setText = (l: Lang, k: keyof PortalTexts, v: string) => onChange({ ...theme, texts: { ...theme.texts, [l]: { ...theme.texts[l], [k]: v } } });
  const move = (i: number, d: -1 | 1) => {
    const blocks = [...theme.blocks];
    [blocks[i], blocks[i + d]] = [blocks[i + d], blocks[i]];
    set("blocks", blocks);
  };
  const applyTemplate = (id: string) => {
    const tpl = templates.find((x) => x.id === id);
    // Keeps what the ISP wrote and uploaded; takes the template's look.
    if (tpl) onChange({ ...tpl.theme, texts: theme.texts, logoUrl: theme.logoUrl, termsUrl: theme.termsUrl, defaultLanguage: theme.defaultLanguage });
  };
  const textOk = contrast(theme.colors.text, theme.colors.background) >= MIN_CONTRAST && contrast(theme.colors.text, theme.colors.surface) >= MIN_CONTRAST;

  return (
    <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_auto]">
      <div className="space-y-6 min-w-0">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="theme-name">Design name</Label>
            <Input id="theme-name" value={name} maxLength={40} onChange={(e) => onNameChange(e.target.value)} placeholder="e.g. Main café" />
          </div>
          <div className="space-y-1.5">
            <Label>Style</Label>
            <ToggleGroup type="single" value={theme.template} onValueChange={(v) => v && applyTemplate(v)} className="justify-start" variant="outline">
              {templates.map((t) => (
                <ToggleGroupItem key={t.id} value={t.id} aria-label={t.label}>{t.label}</ToggleGroupItem>
              ))}
            </ToggleGroup>
          </div>
        </div>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Colours</h3>
          <div className="grid gap-3 grid-cols-2 sm:grid-cols-3">
            {(Object.keys(COLOR_LABEL) as (keyof PortalTheme["colors"])[]).map((k) => (
              <label key={k} className="flex items-center gap-2 rounded-md border p-2 text-sm">
                <input
                  type="color"
                  value={theme.colors[k]}
                  onChange={(e) => set("colors", { ...theme.colors, [k]: e.target.value })}
                  className="h-8 w-10 cursor-pointer rounded border-0 bg-transparent p-0"
                  aria-label={COLOR_LABEL[k]}
                />
                <span className="leading-tight">{COLOR_LABEL[k]}<br /><span className="font-mono text-xs text-muted-foreground">{theme.colors[k]}</span></span>
              </label>
            ))}
          </div>
          {!textOk && (
            <p className="flex items-center gap-2 text-sm text-destructive" role="alert">
              <AlertTriangle className="h-4 w-4" /> Text needs more contrast with the background and cards (WCAG 4.5:1) so everyone can read it in sunlight.
            </p>
          )}
        </section>

        <section className="grid gap-4 sm:grid-cols-3">
          <div className="space-y-1.5">
            <Label>Font</Label>
            <ToggleGroup type="single" variant="outline" value={theme.font} onValueChange={(v) => v && set("font", v as PortalTheme["font"])} className="flex-wrap justify-start">
              <ToggleGroupItem value="system">System</ToggleGroupItem>
              <ToggleGroupItem value="rounded">Rounded</ToggleGroupItem>
              <ToggleGroupItem value="serif">Serif</ToggleGroupItem>
              <ToggleGroupItem value="mono">Mono</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="space-y-1.5">
            <Label>Corners</Label>
            <ToggleGroup type="single" variant="outline" value={theme.radius} onValueChange={(v) => v && set("radius", v as PortalTheme["radius"])} className="justify-start">
              <ToggleGroupItem value="square">Square</ToggleGroupItem>
              <ToggleGroupItem value="rounded">Rounded</ToggleGroupItem>
              <ToggleGroupItem value="pill">Pill</ToggleGroupItem>
            </ToggleGroup>
          </div>
          <div className="space-y-1.5">
            <Label>Packages</Label>
            <ToggleGroup type="single" variant="outline" value={theme.packagesLayout} onValueChange={(v) => v && set("packagesLayout", v as PortalTheme["packagesLayout"])} className="justify-start">
              <ToggleGroupItem value="grid">Grid</ToggleGroupItem>
              <ToggleGroupItem value="list">List</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </section>

        <section className="space-y-3">
          <h3 className="text-sm font-semibold">Words</h3>
          <Tabs value={lang} onValueChange={(v) => setLang(v as Lang)}>
            <TabsList>
              <TabsTrigger value="en">English</TabsTrigger>
              <TabsTrigger value="sw">Kiswahili</TabsTrigger>
            </TabsList>
            {(["en", "sw"] as const).map((l) => (
              <TabsContent key={l} value={l} className="space-y-3">
                {(Object.keys(TEXT_LIMIT) as (keyof PortalTexts)[]).map((k) => {
                  const label = { headline: "Headline", subline: "Sub-heading", promo: "Promo line (optional)", supportNote: "Support note" }[k];
                  const v = theme.texts[l][k];
                  const Field = k === "headline" ? Input : Textarea;
                  return (
                    <div key={k} className="space-y-1.5">
                      <div className="flex justify-between text-sm"><Label htmlFor={`t-${l}-${k}`}>{label}</Label><span className="text-xs text-muted-foreground">{v.length}/{TEXT_LIMIT[k]}</span></div>
                      <Field id={`t-${l}-${k}`} value={v} maxLength={TEXT_LIMIT[k]} rows={2} onChange={(e) => setText(l, k, e.target.value)} />
                    </div>
                  );
                })}
              </TabsContent>
            ))}
          </Tabs>
          <div className="flex items-center gap-3 text-sm">
            <span>Visitors first see</span>
            <ToggleGroup type="single" variant="outline" size="sm" value={theme.defaultLanguage} onValueChange={(v) => v && set("defaultLanguage", v as Lang)}>
              <ToggleGroupItem value="en">English</ToggleGroupItem>
              <ToggleGroupItem value="sw">Kiswahili</ToggleGroupItem>
            </ToggleGroup>
          </div>
        </section>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold">Sections</h3>
          <ol className="divide-y rounded-md border">
            {theme.blocks.map((b, i) => (
              <li key={b.id} className="flex items-center gap-3 px-3 py-2">
                <Switch
                  checked={b.enabled}
                  disabled={b.id === "packages"}
                  onCheckedChange={(on) => set("blocks", theme.blocks.map((x) => (x.id === b.id ? { ...x, enabled: on } : x)))}
                  aria-label={`Show ${BLOCK_LABEL[b.id].label}`}
                />
                <span className="flex-1 text-sm">
                  {BLOCK_LABEL[b.id].label}
                  <span className="block text-xs text-muted-foreground">{BLOCK_LABEL[b.id].hint}</span>
                </span>
                <Button type="button" size="icon" variant="ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label={`Move ${BLOCK_LABEL[b.id].label} up`}><ArrowUp className="h-4 w-4" /></Button>
                <Button type="button" size="icon" variant="ghost" disabled={i === theme.blocks.length - 1} onClick={() => move(i, 1)} aria-label={`Move ${BLOCK_LABEL[b.id].label} down`}><ArrowDown className="h-4 w-4" /></Button>
              </li>
            ))}
          </ol>
        </section>

        <section className="grid gap-4 sm:grid-cols-2">
          {([["logoUrl", "Logo (https link, optional)", "Uses your Branding logo when empty."], ["backgroundImageUrl", "Background image (https link)", "Shown softly behind the page."], ["termsUrl", "Terms of service link", "Needed for the Terms section."]] as const).map(([k, label, hint]) => (
            <div key={k} className="space-y-1.5">
              <Label htmlFor={`u-${k}`}>{label}</Label>
              <Input id={`u-${k}`} type="url" inputMode="url" placeholder="https://" value={theme[k] ?? ""} onChange={(e) => set(k, e.target.value.trim() || null)} aria-invalid={!https(theme[k] ?? "")} />
              <p className="text-xs text-muted-foreground">{hint}</p>
            </div>
          ))}
          <label className="flex items-center gap-3 self-center text-sm">
            <Switch checked={theme.showPoweredBy} onCheckedChange={(v) => set("showPoweredBy", v)} /> Show “Powered by NetPort”
          </label>
        </section>
      </div>

      <aside className="space-y-3 lg:sticky lg:top-4 self-start">
        <div className="flex items-center justify-between gap-2">
          <ToggleGroup type="single" size="sm" variant="outline" value={device} onValueChange={(v) => v && setDevice(v as PreviewDevice)} aria-label="Preview device">
            {DEVICES.map((d) => (
              <ToggleGroupItem key={d.id} value={d.id} aria-label={d.label}><d.icon className="h-4 w-4" /></ToggleGroupItem>
            ))}
          </ToggleGroup>
          <ToggleGroup type="single" size="sm" variant="outline" value={lang} onValueChange={(v) => v && setLang(v as Lang)} aria-label="Preview language">
            <ToggleGroupItem value="en">EN</ToggleGroupItem>
            <ToggleGroupItem value="sw">SW</ToggleGroupItem>
          </ToggleGroup>
        </div>
        <PortalPreview theme={theme} isp={isp} packages={packages} lang={lang} device={device} className="mx-auto" />
        <p className="text-center text-xs text-muted-foreground">Live preview with your real hotspot packages.</p>
      </aside>
    </div>
  );
}
