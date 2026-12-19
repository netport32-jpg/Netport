import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage, newIdempotencyKey } from "@/lib/api";
import type { BatchInput, CodeStyle, VoucherBatch, VoucherMode, VoucherValidity } from "@/lib/resale-api";

export interface PlanOption {
  id: string;
  name: string;
  price: number;
}

const MIN_LENGTH: Record<CodeStyle["charset"], number> = { numeric: 10, letters: 7, mixed: 7 };
const SAMPLE: Record<CodeStyle["charset"], string> = { numeric: "0123456789", letters: "ACDEFGHJKMNPQRTUVWXYZ", mixed: "ACDEFGHJKMNPQRTUVWXYZ2345679" };
const NONE = "none";

/** What the generator form holds (strings for inputs; converted on submit). */
interface Form {
  name: string;
  notes: string;
  planId: string;
  quantity: string;
  charset: CodeStyle["charset"];
  length: string;
  prefix: string;
  mode: VoucherMode;
  validity: VoucherValidity;
  windowStart: string;
  windowEnd: string;
  useBy: string;
  deviceLimit: string;
  faceValue: string;
  resellerId: string;
  nasId: string;
}

/** Form → API body; returns the first problem instead when the form is not valid. */
export function toBatchInput(f: Form): BatchInput | string {
  const qty = Number(f.quantity);
  if (f.name.trim().length < 2) return "Give the batch a name.";
  if (!f.planId) return "Pick a package.";
  if (!Number.isInteger(qty) || qty < 1 || qty > 10_000) return "Quantity: 1 to 10,000.";
  const length = Number(f.length);
  if (!Number.isInteger(length) || length < MIN_LENGTH[f.charset] || length > 12) return `Code length: ${MIN_LENGTH[f.charset]} to 12 for this style.`;
  const prefix = f.prefix.toUpperCase().replace(/[\s-]/g, "");
  if (!/^[A-Z0-9]{0,4}$/.test(prefix)) return "Prefix: up to 4 letters or digits.";
  if (f.validity === "fixed_window" && (!f.windowStart || !f.windowEnd || f.windowEnd <= f.windowStart)) return "Set when the window starts and ends.";
  if (f.validity === "use_by" && !f.useBy) return "Pick the last day the vouchers can be used.";
  const face = f.faceValue.trim() ? Number(f.faceValue) : undefined;
  if (face !== undefined && (!Number.isInteger(face) || face < 0)) return "Printed price must be a whole number of shillings.";
  const devices = f.deviceLimit.trim() ? Number(f.deviceLimit) : undefined;
  if (devices !== undefined && (!Number.isInteger(devices) || devices < 1 || devices > 10)) return "Devices: 1 to 10.";
  return {
    name: f.name.trim(),
    ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
    planId: f.planId,
    quantity: qty,
    codeStyle: { charset: f.charset, length, prefix },
    mode: f.mode,
    validity: f.validity,
    ...(f.validity === "fixed_window" ? { windowStart: new Date(f.windowStart).toISOString(), windowEnd: new Date(f.windowEnd).toISOString() } : {}),
    ...(f.validity === "use_by" ? { useBy: f.useBy } : {}),
    ...(devices !== undefined ? { deviceLimit: devices } : {}),
    ...(face !== undefined ? { faceValue: face } : {}),
    ...(f.resellerId && f.resellerId !== NONE ? { resellerId: f.resellerId } : {}),
    ...(f.nasId && f.nasId !== NONE ? { nasIds: [f.nasId] } : {}),
  };
}

export const formFrom = (b?: VoucherBatch | null, quantity?: number): Form => ({
  name: b ? `${b.name.replace(/\s*\(again.*\)$/, "")} (again ${new Date().toLocaleDateString("en-KE")})` : "",
  notes: "",
  planId: b?.planId ?? "",
  quantity: String(quantity ?? b?.quantity ?? 50),
  charset: b?.codeStyle.charset ?? "mixed",
  length: String(b?.codeStyle.length ?? 8),
  prefix: b?.codeStyle.prefix ?? "",
  mode: b?.mode ?? "single",
  validity: b?.validity === "fixed_window" ? "first_use" : (b?.validity ?? "first_use"),
  windowStart: "",
  windowEnd: "",
  useBy: "",
  deviceLimit: b?.deviceLimit ? String(b.deviceLimit) : "",
  faceValue: b?.faceValue != null ? String(b.faceValue) : "",
  resellerId: b?.resellerId ?? NONE,
  nasId: b?.nasIds[0] ?? NONE,
});

/** Voucher studio "Generate" (MASTER_PLAN §30.2), also "Print 50 more like last time" via `like`. */
export function GenerateBatchDialog({
  open,
  like,
  forReseller,
  plans,
  resellers,
  routers,
  create,
  onClose,
  onCreated,
}: {
  open: boolean;
  like?: { batch: VoucherBatch; quantity: number } | null;
  /** Opened from a reseller's page: the batch goes to them. */
  forReseller?: { id: string; name: string } | null;
  plans: PlanOption[];
  resellers: { id: string; name: string }[] | null;
  routers: { id: string; name: string }[] | null;
  create: (b: BatchInput, key: string) => Promise<VoucherBatch>;
  onClose: () => void;
  onCreated: (b: VoucherBatch) => void;
}) {
  const [f, setF] = useState<Form>(formFrom());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const key = useRef(newIdempotencyKey());

  useEffect(() => {
    if (!open) return;
    const base = like ? formFrom(like.batch, like.quantity) : { ...formFrom(), planId: plans[0]?.id ?? "" };
    setF(forReseller ? { ...base, resellerId: forReseller.id, name: base.name || `${forReseller.name} stock` } : base);
    setError(null);
    key.current = newIdempotencyKey();
  }, [open, like, plans, forReseller]);

  const set = (p: Partial<Form>) => {
    setF((x) => ({ ...x, ...p }));
    key.current = newIdempotencyKey(); // a different batch is a different request
  };
  const example = useMemo(() => {
    const n = Number(f.length) || 8;
    const body = Array.from({ length: n }, (_, i) => SAMPLE[f.charset][(i * 7 + 3) % SAMPLE[f.charset].length]).join("");
    const prefix = f.prefix.toUpperCase().replace(/[\s-]/g, "");
    return [prefix, ...(body.match(n % 4 === 0 ? /.{1,4}/g : /.{1,3}/g) ?? [])].filter(Boolean).join("-");
  }, [f.charset, f.length, f.prefix]);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = toBatchInput(f);
    if (typeof input === "string") return setError(input);
    setBusy(true);
    setError(null);
    try {
      onCreated(await create(input, key.current));
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const plan = plans.find((p) => p.id === f.planId);
  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{forReseller ? `Give vouchers to ${forReseller.name}` : like ? "Make more like this" : "Generate vouchers"}</DialogTitle>
          <DialogDescription>Codes are random and hard to guess. You can print them right after.</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit} noValidate>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="gb-name">Batch name</Label>
            <Input id="gb-name" value={f.name} maxLength={60} placeholder="e.g. December front desk" onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gb-plan">Package</Label>
            <Select value={f.planId} onValueChange={(v) => set({ planId: v })}>
              <SelectTrigger id="gb-plan"><SelectValue placeholder="Hotspot package" /></SelectTrigger>
              <SelectContent>{plans.map((p) => <SelectItem key={p.id} value={p.id}>{p.name} · KES {p.price}</SelectItem>)}</SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gb-qty">How many</Label>
            <Input id="gb-qty" inputMode="numeric" value={f.quantity} onChange={(e) => set({ quantity: e.target.value.replace(/\D/g, "") })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gb-charset">Code style</Label>
            <Select value={f.charset} onValueChange={(v) => set({ charset: v as Form["charset"], length: String(Math.max(Number(f.length) || 0, MIN_LENGTH[v as Form["charset"]])) })}>
              <SelectTrigger id="gb-charset"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="mixed">Letters and digits</SelectItem>
                <SelectItem value="letters">Letters only</SelectItem>
                <SelectItem value="numeric">Digits only</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="gb-len">Length</Label>
              <Input id="gb-len" inputMode="numeric" value={f.length} onChange={(e) => set({ length: e.target.value.replace(/\D/g, "") })} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="gb-prefix">Prefix</Label>
              <Input id="gb-prefix" value={f.prefix} maxLength={5} placeholder="KAS" onChange={(e) => set({ prefix: e.target.value })} />
            </div>
          </div>
          <p className="text-xs text-muted-foreground sm:col-span-2">Looks like <span className="font-mono">{example}</span>. No 0/O, 1/I/L or S/5 mix-ups.</p>
          <div className="space-y-1.5">
            <Label htmlFor="gb-mode">Login</Label>
            <Select value={f.mode} onValueChange={(v) => set({ mode: v as VoucherMode })}>
              <SelectTrigger id="gb-mode"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="single">One code (simplest)</SelectItem>
                <SelectItem value="user_pin">Code + 4-digit PIN</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gb-validity">When the time starts</Label>
            <Select value={f.validity} onValueChange={(v) => set({ validity: v as VoucherValidity })}>
              <SelectTrigger id="gb-validity"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="first_use">On first use</SelectItem>
                <SelectItem value="use_by">On first use, but used by a date</SelectItem>
                <SelectItem value="fixed_window">Fixed window (events)</SelectItem>
              </SelectContent>
            </Select>
          </div>
          {f.validity === "use_by" && (
            <div className="space-y-1.5 sm:col-span-2">
              <Label htmlFor="gb-useby">Last day to use</Label>
              <Input id="gb-useby" type="date" value={f.useBy} onChange={(e) => set({ useBy: e.target.value })} />
            </div>
          )}
          {f.validity === "fixed_window" && (
            <>
              <div className="space-y-1.5">
                <Label htmlFor="gb-ws">Starts</Label>
                <Input id="gb-ws" type="datetime-local" value={f.windowStart} onChange={(e) => set({ windowStart: e.target.value })} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="gb-we">Ends</Label>
                <Input id="gb-we" type="datetime-local" value={f.windowEnd} onChange={(e) => set({ windowEnd: e.target.value })} />
              </div>
            </>
          )}
          <div className="space-y-1.5">
            <Label htmlFor="gb-face">Price on the card (KES)</Label>
            <Input id="gb-face" inputMode="numeric" placeholder={plan ? String(plan.price) : ""} value={f.faceValue} onChange={(e) => set({ faceValue: e.target.value.replace(/\D/g, "") })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="gb-dev">Devices per voucher</Label>
            <Input id="gb-dev" inputMode="numeric" placeholder="Package default" value={f.deviceLimit} onChange={(e) => set({ deviceLimit: e.target.value.replace(/\D/g, "") })} />
          </div>
          {routers && routers.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="gb-nas">Only on router</Label>
              <Select value={f.nasId} onValueChange={(v) => set({ nasId: v })}>
                <SelectTrigger id="gb-nas"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Any of my hotspots</SelectItem>
                  {routers.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          )}
          {!forReseller && resellers && resellers.length > 0 && (
            <div className="space-y-1.5">
              <Label htmlFor="gb-res">Give to reseller</Label>
              <Select value={f.resellerId} onValueChange={(v) => set({ resellerId: v })}>
                <SelectTrigger id="gb-res"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE}>Keep (ISP stock)</SelectItem>
                  {resellers.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                </SelectContent>
              </Select>
              {f.resellerId !== NONE && <p className="text-xs text-muted-foreground">Wholesale resellers pay for these from their wallet.</p>}
            </div>
          )}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="gb-notes">Notes</Label>
            <Textarea id="gb-notes" rows={2} maxLength={500} value={f.notes} onChange={(e) => set({ notes: e.target.value })} />
          </div>
          {error && <p className="text-sm text-destructive sm:col-span-2" role="alert">{error}</p>}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy || !plans.length}>{busy ? "Generating…" : `Generate ${Number(f.quantity) || 0} vouchers`}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
