import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";
import { errorMessage } from "@/lib/api";
import type { Reseller, ResellerInput, ResellerModel } from "@/lib/resale-api";

interface Form {
  name: string;
  phone: string;
  email: string;
  model: ResellerModel;
  discountPct: string;
  creditLimit: string;
  siteIds: string[];
  notes: string;
}

const empty: Form = { name: "", phone: "", email: "", model: "wholesale", discountPct: "10", creditLimit: "0", siteIds: [], notes: "" };
const fromReseller = (r: Reseller): Form => ({
  name: r.name,
  phone: r.phone,
  email: r.email ?? "",
  model: r.model,
  discountPct: String(r.discountPct),
  creditLimit: String(r.creditLimit),
  siteIds: r.siteIds,
  notes: r.notes ?? "",
});

/** Form → API body, or the first problem. */
export function toResellerInput(f: Form): ResellerInput | string {
  if (f.name.trim().length < 2) return "Enter the reseller's name or shop name.";
  if (!/^(?:\+?254|0)?(7\d{8}|1\d{8})$/.test(f.phone.replace(/[\s-]/g, ""))) return "Enter a Kenyan mobile number, e.g. 0712 345 678.";
  if (f.email.trim() && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(f.email.trim())) return "That email doesn't look right.";
  const discount = Number(f.discountPct);
  if (!Number.isInteger(discount) || discount < 0 || discount > 90) return "Discount: 0 to 90%.";
  const credit = Number(f.creditLimit || 0);
  if (!Number.isInteger(credit) || credit < 0) return "Credit limit must be a whole number of shillings.";
  return {
    name: f.name.trim(),
    phone: f.phone.replace(/[\s-]/g, ""),
    ...(f.email.trim() ? { email: f.email.trim() } : {}),
    model: f.model,
    discountPct: discount,
    creditLimit: credit,
    siteIds: f.siteIds,
    ...(f.notes.trim() ? { notes: f.notes.trim() } : {}),
  };
}

/** Add or edit a reseller. */
export function ResellerForm({
  open,
  editing,
  sites,
  save,
  onClose,
}: {
  open: boolean;
  editing: Reseller | null;
  sites: { id: string; name: string }[];
  save: (b: ResellerInput) => Promise<unknown>;
  onClose: () => void;
}) {
  const [f, setF] = useState<Form>(empty);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) {
      setF(editing ? fromReseller(editing) : empty);
      setError(null);
    }
  }, [open, editing]);

  const set = (p: Partial<Form>) => setF((x) => ({ ...x, ...p }));
  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const input = toResellerInput(f);
    if (typeof input === "string") return setError(input);
    setBusy(true);
    setError(null);
    try {
      await save(input);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={(o) => !o && onClose()}>
      <DialogContent className="max-w-lg max-h-[92vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{editing ? `Edit ${editing.name}` : "Add a reseller"}</DialogTitle>
          <DialogDescription>{editing ? "Changes apply to their next purchase." : "They get an SMS with a one-time password to sign in at /reseller."}</DialogDescription>
        </DialogHeader>
        <form className="grid gap-4 sm:grid-cols-2" onSubmit={submit} noValidate>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="rs-name">Name or shop</Label>
            <Input id="rs-name" value={f.name} maxLength={80} onChange={(e) => set({ name: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rs-phone">Phone (sign-in)</Label>
            <Input id="rs-phone" inputMode="tel" value={f.phone} onChange={(e) => set({ phone: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rs-email">Email (optional)</Label>
            <Input id="rs-email" type="email" value={f.email} onChange={(e) => set({ email: e.target.value })} />
          </div>
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="rs-model">How they pay</Label>
            <Select value={f.model} onValueChange={(v) => set({ model: v as ResellerModel })}>
              <SelectTrigger id="rs-model"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="wholesale">Prepaid wallet: buy vouchers at a discount</SelectItem>
                <SelectItem value="commission">Consignment: you give stock, they pay as they sell</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rs-disc">Discount off package price (%)</Label>
            <Input id="rs-disc" inputMode="numeric" value={f.discountPct} onChange={(e) => set({ discountPct: e.target.value.replace(/\D/g, "") })} />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="rs-credit">Credit limit (KES)</Label>
            <Input id="rs-credit" inputMode="numeric" value={f.creditLimit} onChange={(e) => set({ creditLimit: e.target.value.replace(/\D/g, "") })} />
            <p className="text-xs text-muted-foreground">How far below zero the wallet may go. 0 = prepaid only.</p>
          </div>
          {sites.length > 0 && (
            <fieldset className="space-y-1.5 sm:col-span-2">
              <legend className="text-sm font-medium">Sells at (flags vouchers used elsewhere)</legend>
              <div className="grid grid-cols-2 gap-2">
                {sites.map((s) => (
                  <label key={s.id} className="flex items-center gap-2 text-sm">
                    <Checkbox
                      checked={f.siteIds.includes(s.id)}
                      onCheckedChange={(c) => set({ siteIds: c ? [...f.siteIds, s.id] : f.siteIds.filter((x) => x !== s.id) })}
                    />
                    {s.name}
                  </label>
                ))}
              </div>
            </fieldset>
          )}
          <div className="space-y-1.5 sm:col-span-2">
            <Label htmlFor="rs-notes">Notes</Label>
            <Textarea id="rs-notes" rows={2} maxLength={500} value={f.notes} onChange={(e) => set({ notes: e.target.value })} />
          </div>
          {error && <p className="text-sm text-destructive sm:col-span-2" role="alert">{error}</p>}
          <DialogFooter className="sm:col-span-2">
            <Button type="button" variant="outline" onClick={onClose}>Cancel</Button>
            <Button type="submit" disabled={busy}>{busy ? "Saving…" : editing ? "Save" : "Add reseller"}</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
