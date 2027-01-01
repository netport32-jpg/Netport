import { useEffect, useMemo, useState } from "react";
import { Download, Printer } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { downloadText, errorMessage } from "@/lib/api";
import type { VoucherBatch, VoucherCode } from "@/lib/resale-api";
import { LAYOUTS, voucherCsv, voucherSheetHtml, type PrintCard, type PrintLayout, type PrintOptions } from "@/lib/voucher-print";
import { toast } from "@/hooks/use-toast";

export interface PrintBranding {
  ispName: string;
  logoUrl: string | null;
  color: string;
  supportPhone: string | null;
  dnsName: string;
}

const PREFS_KEY = "np-voucher-print";
type Prefs = Pick<PrintOptions, "layout" | "language" | "showQr" | "wifiName" | "dnsName">;

function loadPrefs(fallback: Prefs): Prefs {
  try {
    return { ...fallback, ...(JSON.parse(localStorage.getItem(PREFS_KEY) ?? "{}") as Partial<Prefs>) };
  } catch {
    return fallback;
  }
}

/**
 * Print designer (MASTER_PLAN §30.2): layout per A4 or thermal roll, language, QR, price; live
 * preview of the first page; print → the browser saves a PDF. Settings are remembered per browser.
 */
export function PrintDialog({
  batch,
  loadCodes,
  branding,
  onClose,
}: {
  batch: VoucherBatch | null;
  loadCodes: (batch: VoucherBatch) => Promise<VoucherCode[]>;
  branding: PrintBranding;
  onClose: () => void;
}) {
  const [prefs, setPrefs] = useState<Prefs>(() => loadPrefs({ layout: "a4-21", language: "both", showQr: true, wifiName: "", dnsName: branding.dnsName }));
  const [showPrice, setShowPrice] = useState(true);
  const [unusedOnly, setUnusedOnly] = useState(true);
  const [codes, setCodes] = useState<VoucherCode[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!batch) return;
    setCodes(null);
    setError(null);
    loadCodes(batch).then(setCodes, (e: unknown) => setError(errorMessage(e)));
  }, [batch, loadCodes]);

  const update = (p: Partial<Prefs>) => {
    const next = { ...prefs, ...p };
    setPrefs(next);
    localStorage.setItem(PREFS_KEY, JSON.stringify(next));
  };

  const cards: PrintCard[] = useMemo(
    () => (codes ?? []).filter((c) => !unusedOnly || c.status === "unused").map((c) => ({ code: c.code, display: c.display, pin: c.pin, serial: c.serial })),
    [codes, unusedOnly],
  );
  const options: PrintOptions | null = useMemo(
    () =>
      batch
        ? {
            ...prefs,
            // Until the ISP types their network name, use their brand name (loaded asynchronously).
            wifiName: prefs.wifiName.trim() || branding.ispName,
            ispName: branding.ispName,
            logoUrl: branding.logoUrl,
            color: branding.color,
            supportPhone: branding.supportPhone,
            planName: batch.planName,
            validityText: batch.validity === "fixed_window" && batch.windowEnd ? `until ${new Date(batch.windowEnd).toLocaleDateString("en-KE")}` : "",
            price: showPrice ? (batch.faceValue ?? batch.planPrice) : null,
            batchName: batch.name,
          }
        : null,
    [batch, prefs, branding, showPrice],
  );
  const L = LAYOUTS[prefs.layout];
  const preview = useMemo(() => (options ? voucherSheetHtml(cards.slice(0, L.thermal ? 3 : L.cols * L.rows), options, { preview: true }) : ""), [cards, options, L]);

  const print = () => {
    if (!options) return;
    const w = window.open("", "_blank");
    if (!w) return toast({ title: "Allow pop-ups to print", description: "Your browser blocked the print window.", variant: "destructive" });
    w.document.open();
    // security-check: voucherSheetHtml escapes every value
    w.document.write(voucherSheetHtml(cards, options));
    w.document.close();
    // Give the logo a moment to load, then open the print dialog (Save as PDF lives there).
    setTimeout(() => {
      w.focus();
      w.print();
    }, 400);
  };

  return (
    <Dialog open={!!batch} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-5xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>Print {batch?.name}</DialogTitle>
          <DialogDescription>Pick a layout, check the preview, then print or save as PDF from the print window.</DialogDescription>
        </DialogHeader>
        <div className="grid gap-6 md:grid-cols-[18rem_1fr]">
          <div className="space-y-4">
            <div className="space-y-1.5">
              <Label htmlFor="vp-layout">Layout</Label>
              <Select value={prefs.layout} onValueChange={(v) => update({ layout: v as PrintLayout })}>
                <SelectTrigger id="vp-layout"><SelectValue /></SelectTrigger>
                <SelectContent>{Object.entries(LAYOUTS).map(([k, l]) => <SelectItem key={k} value={k}>{l.label}</SelectItem>)}</SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vp-lang">Instructions</Label>
              <Select value={prefs.language} onValueChange={(v) => update({ language: v as Prefs["language"] })}>
                <SelectTrigger id="vp-lang"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="both">English + Kiswahili</SelectItem>
                  <SelectItem value="en">English</SelectItem>
                  <SelectItem value="sw">Kiswahili</SelectItem>
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="vp-wifi">Wi-Fi name on the card</Label>
              <Input id="vp-wifi" value={prefs.wifiName} placeholder={branding.ispName} maxLength={32} onChange={(e) => update({ wifiName: e.target.value })} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="vp-qr">QR code</Label>
              <Switch id="vp-qr" checked={prefs.showQr} onCheckedChange={(v) => update({ showQr: v })} />
            </div>
            {prefs.showQr && (
              <div className="space-y-1.5">
                <Label htmlFor="vp-dns">Hotspot address</Label>
                <Input id="vp-dns" value={prefs.dnsName} maxLength={60} onChange={(e) => update({ dnsName: e.target.value.trim().toLowerCase() })} />
                <p className="text-xs text-muted-foreground">Scanning logs the phone in on your hotspot. Cards with a PIN print without a QR.</p>
              </div>
            )}
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="vp-price">Print the price{batch?.faceValue != null ? ` (KES ${batch.faceValue})` : ""}</Label>
              <Switch id="vp-price" checked={showPrice} onCheckedChange={setShowPrice} />
            </div>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="vp-unused">Unused codes only</Label>
              <Switch id="vp-unused" checked={unusedOnly} onCheckedChange={setUnusedOnly} />
            </div>
            <p className="text-sm text-muted-foreground" role="status">
              {error ? <span className="text-destructive">{error}</span> : codes ? `${cards.length} card${cards.length === 1 ? "" : "s"}` : "Loading codes…"}
            </p>
          </div>
          <iframe title="Print preview" className="h-[60vh] w-full rounded-md border bg-muted" sandbox="" srcDoc={preview} />
        </div>
        <DialogFooter className="gap-2">
          <Button
            variant="outline"
            disabled={!cards.length || !options}
            onClick={() => options && downloadText(`${batch!.name.replace(/[^\w-]+/g, "_")}.csv`, voucherCsv(cards, options))}
          >
            <Download className="mr-1 h-4 w-4" /> CSV
          </Button>
          <Button disabled={!cards.length} onClick={print}>
            <Printer className="mr-1 h-4 w-4" /> Print / PDF
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export const describeValidity = (b: Pick<VoucherBatch, "validity" | "useBy" | "windowStart" | "windowEnd">) =>
  b.validity === "first_use"
    ? "Starts on first use"
    : b.validity === "use_by"
      ? `Use by ${b.useBy}`
      : `${b.windowStart ? new Date(b.windowStart).toLocaleString("en-KE") : ""} – ${b.windowEnd ? new Date(b.windowEnd).toLocaleString("en-KE") : ""}`;
