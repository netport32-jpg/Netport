import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/api";
import { customerTax, type CustomerTax } from "@/lib/tax-api";
import { TaxPaperList } from "./TaxPaperList";
import { cleanPin, KRA_PIN, PIN_HINT } from "./tax-words";

const MINE = ["me", "tax"];
const useMine = () => useQuery({ queryKey: MINE, queryFn: customerTax.mine, staleTime: 5 * 60_000, retry: false });

function PinForm({ value, save, big }: { value: string | null; save: (pin: string) => Promise<unknown>; big?: boolean }) {
  const [pin, setPin] = useState(value ?? "");
  useEffect(() => setPin(value ?? ""), [value]);
  const clean = cleanPin(pin);
  const ok = clean === "" || KRA_PIN.test(clean);
  const m = useMutation({ mutationFn: () => save(clean), onSuccess: () => toast.success("Saved"), onError: (e) => toast.error(errorMessage(e)) });
  return (
    <form className="mt-3 flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); m.mutate(); }}>
      <div className="min-w-0 flex-1 basis-52 space-y-1.5">
        <Label htmlFor="kra-pin">KRA PIN</Label>
        <Input id="kra-pin" className={big ? "h-12 font-mono text-base" : "font-mono"} value={pin} maxLength={20} autoCapitalize="characters" autoComplete="off" aria-describedby="kra-pin-hint" aria-invalid={!ok} onChange={(e) => setPin(e.target.value)} />
        <p id="kra-pin-hint" className={ok ? "text-xs text-muted-foreground" : "text-xs font-medium text-danger"}>{PIN_HINT}</p>
      </div>
      <Button type="submit" size={big ? "lg" : "default"} disabled={!ok || clean === (value ?? "") || m.isPending} className="mb-5">{m.isPending ? "Saving…" : "Save"}</Button>
    </form>
  );
}

/** Customer app, Account: only there when their provider issues tax invoices. */
export function MyKraPin() {
  const qc = useQueryClient();
  const q = useMine();
  if (!q.data?.available) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <h2 className="text-lg font-semibold">Tax invoices for a business</h2>
      <p className="text-sm text-muted-foreground">Give the KRA PIN of your business and your next tax invoices carry it. Leave it empty for a home.</p>
      <PinForm big value={q.data.kraPin} save={async (pin) => { const r = await customerTax.savePin(pin); qc.setQueryData<CustomerTax>(MINE, (o) => o && { ...o, kraPin: r.kraPin }); }} />
    </section>
  );
}

/** Customer app, Payments. */
export function MyTaxInvoices() {
  const q = useMine();
  if (!q.data?.available || !q.data.invoices.length) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <h2 className="text-lg font-semibold">Tax invoices</h2>
      <p className="text-sm text-muted-foreground">Accepted by KRA. Open one to print it or save it as PDF.</p>
      <TaxPaperList papers={q.data.invoices} />
    </section>
  );
}

/** One customer's page in the console, for staff who may see tax invoices. */
export function CustomerTaxCard({ customerId, canEdit }: { customerId: string; canEdit: boolean }) {
  const qc = useQueryClient();
  const key = ["admin", "customer", customerId, "tax"];
  const q = useQuery({ queryKey: key, queryFn: () => customerTax.of(customerId) });
  if (!q.data?.available) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-5">
      <h2 className="font-semibold">Tax invoices</h2>
      {canEdit ? (
        <PinForm value={q.data.kraPin} save={async (pin) => { const r = await customerTax.savePinOf(customerId, pin); qc.setQueryData<CustomerTax>(key, (o) => o && { ...o, kraPin: r.kraPin }); }} />
      ) : (
        <p className="mt-1 text-sm text-muted-foreground">KRA PIN: {q.data.kraPin ?? "none"}</p>
      )}
      {q.data.invoices.length ? <TaxPaperList papers={q.data.invoices} /> : <p className="mt-2 text-sm text-muted-foreground">None accepted by KRA yet.</p>}
    </section>
  );
}

/** Plan & billing: NetPort's own tax invoices to this ISP. Nothing is shown until there is one. */
export function TaxInvoicesFromNetport() {
  const q = useQuery({ queryKey: ["tax", "from-netport"], queryFn: customerTax.fromNetport, retry: false });
  if (!q.data?.length) return null;
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <h2 className="text-base font-semibold">Tax invoices from NetPort</h2>
      <TaxPaperList papers={q.data} />
    </section>
  );
}
