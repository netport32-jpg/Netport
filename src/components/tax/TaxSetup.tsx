import { useState, type ReactNode } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, ChevronDown, Circle } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage } from "@/lib/api";
import { cn } from "@/lib/utils";
import type { CheckKey, TaxCode, TaxDetails, TaxLine, TaxOverview, TaxSellerApi, TaxStep } from "@/lib/tax-api";
import { cleanPin, CODE_NAMES, KRA_PIN, PIN_HINT } from "./tax-words";

const SELECT = "block h-10 w-full rounded-md border border-input bg-background px-3 text-sm";
interface Props { client: TaxSellerApi; overview: TaxOverview; canManage: boolean; netport?: boolean }

export const useTaxSave = (client: TaxSellerApi) => {
  const qc = useQueryClient();
  return (o: TaxOverview) => {
    qc.setQueryData([client.base, "overview"], o);
    void qc.invalidateQueries({ queryKey: [client.base] });
    if (client.base.startsWith("/platform")) void qc.invalidateQueries({ queryKey: ["platform", "tax"] });
  };
};

/** The steps before the first invoice, one open at a time: the first that is not done. */
export function TaxSetup({ client, overview, canManage, netport }: Props) {
  const done = (k: CheckKey) => overview.checklist.find((c) => c.key === k)?.done ?? true;
  const who = netport ? "NetPort" : "your business";
  const steps: { id: string; title: string; text: string; done: boolean; body: ReactNode }[] = [
    { id: "details", title: `About ${who}`, text: "Name, KRA PIN and how you are taxed", done: done("details") && done("excise") && done("hotspot"), body: <Details client={client} overview={overview} canManage={canManage} netport={netport} /> },
    { id: "codes", title: netport ? "A tax code for each thing you sell" : "A tax code for each package", text: "Your accountant knows which one", done: done("codes"), body: <Codes client={client} canManage={canManage} vat={overview.details.vatRegistered} /> },
    { id: "papers", title: "Accountant, KRA and the provider", text: "Three things done outside NetPort", done: done("accountant") && done("agreement") && done("kra_signup"), body: <Papers client={client} overview={overview} canManage={canManage} /> },
    { id: "test", title: "Connect and send a test invoice", text: "Nothing real is sent yet", done: done("connected") && done("test"), body: <Connect client={client} overview={overview} canManage={canManage} want="test" tested={done("test")} /> },
    { id: "live", title: "Connect for real", text: "With the provider's real key", done: done("live"), body: <Connect client={client} overview={overview} canManage={canManage} want="live" tested={done("test")} /> },
  ];
  const first = steps.find((s) => !s.done)?.id ?? null;
  const [picked, setPicked] = useState<string | null | undefined>(undefined);
  const open = picked === undefined ? first : picked;
  const n = steps.filter((s) => s.done).length;
  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="font-semibold">Set up</h2>
        <p className="text-sm text-muted-foreground">{n} of {steps.length} done</p>
      </div>
      <ol className="mt-3 divide-y divide-border">
        {steps.map((s, i) => {
          const isOpen = open === s.id;
          return (
            <li key={s.id}>
              <button type="button" className="flex w-full items-center gap-3 rounded-md py-3 text-left" aria-expanded={isOpen} aria-controls={`tax-step-${s.id}`} onClick={() => setPicked(isOpen ? null : s.id)}>
                {s.done ? <CheckCircle2 className="h-5 w-5 shrink-0 text-success" aria-label="Done" /> : <Circle className="h-5 w-5 shrink-0 text-muted-foreground" aria-label="Not done" />}
                <span className="min-w-0 flex-1">
                  <span className="block font-medium">{i + 1}. {s.title}</span>
                  <span className="block text-sm text-muted-foreground">{s.text}</span>
                </span>
                <ChevronDown className={cn("h-4 w-4 shrink-0 text-muted-foreground transition-transform", isOpen && "rotate-180")} aria-hidden />
              </button>
              {isOpen && <div id={`tax-step-${s.id}`} className="pb-5 sm:pl-8">{s.body}</div>}
            </li>
          );
        })}
      </ol>
    </section>
  );
}

function Choice<T>({ name, label, hint, value, options, onChange, disabled }: { name: string; label: string; hint?: string; value: T | null; options: [T, string][]; onChange: (v: T) => void; disabled: boolean }) {
  return (
    <fieldset className="space-y-1.5" disabled={disabled}>
      <legend className="text-sm font-medium">{label}</legend>
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      <div className="flex flex-wrap gap-x-5 gap-y-1">
        {options.map(([v, text]) => (
          <label key={text} className="flex min-h-9 items-center gap-2 text-sm">
            <input type="radio" name={name} className="h-4 w-4 accent-primary" checked={value === v} onChange={() => onChange(v)} /> {text}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

function Details({ client, overview, canManage, netport }: Props) {
  const saved = useTaxSave(client);
  const d = overview.details;
  const [f, setF] = useState<Omit<TaxDetails, "exciseCleared">>({ kraPin: d.kraPin, registeredName: d.registeredName, address: d.address, branch: d.branch, vatRegistered: d.vatRegistered, chargesExcise: d.chargesExcise, hotspotSales: d.hotspotSales });
  const set = (p: Partial<typeof f>) => setF((o) => ({ ...o, ...p }));
  const pin = cleanPin(f.kraPin ?? "");
  const pinOk = !pin || KRA_PIN.test(pin);
  const hotspot = overview.checklist.some((c) => c.key === "hotspot");
  const save = useMutation({
    mutationFn: () => {
      const clean = { ...f, kraPin: pin || null, registeredName: f.registeredName?.trim() || null, address: f.address?.trim() || null, branch: f.branch?.trim() || null };
      // Only what was filled in: the rest can follow later.
      return client.saveDetails(Object.fromEntries(Object.entries(clean).filter(([k, v]) => k === "branch" || v !== null)));
    },
    onSuccess: (o) => { saved(o); toast.success("Saved"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const text = (k: "registeredName" | "address" | "branch", label: string, hint: string, max: number) => (
    <div className="space-y-1.5">
      <Label htmlFor={`tax-${k}`}>{label}</Label>
      <Input id={`tax-${k}`} disabled={!canManage} maxLength={max} value={f[k] ?? ""} onChange={(e) => set({ [k]: e.target.value })} />
      <p className="text-xs text-muted-foreground">{hint}</p>
    </div>
  );
  return (
    <form className="space-y-4" onSubmit={(e) => { e.preventDefault(); save.mutate(); }}>
      <div className="grid gap-4 sm:grid-cols-2">
        {text("registeredName", "Registered name", "As on your KRA PIN certificate", 200)}
        <div className="space-y-1.5">
          <Label htmlFor="tax-pin">KRA PIN</Label>
          <Input id="tax-pin" className="font-mono" disabled={!canManage || overview.mode !== "off"} maxLength={20} aria-invalid={!pinOk} value={f.kraPin ?? ""} onChange={(e) => set({ kraPin: e.target.value })} />
          <p className={pinOk ? "text-xs text-muted-foreground" : "text-xs font-medium text-danger"}>{overview.mode !== "off" ? "Switch tax invoices off to change it" : PIN_HINT}</p>
        </div>
        {text("address", "Address", "Printed on every invoice", 300)}
        {text("branch", "KRA branch", "Only if you have more than one. Otherwise leave it empty", 100)}
      </div>
      <Choice name="vat" label="Are you registered for VAT?" value={f.vatRegistered} options={[[true, "Yes"], [false, "No"]]} disabled={!canManage} onChange={(v) => set({ vatRegistered: v })} />
      <Choice name="excise" label="Do you charge excise duty on internet?" hint="Ask your accountant. It depends on your licence." value={f.chargesExcise} options={[[false, "No"], [true, "Yes"]]} disabled={!canManage} onChange={(v) => set({ chargesExcise: v })} />
      {f.chargesExcise && !d.exciseCleared && <p className="rounded-lg bg-warning-soft px-3 py-2 text-sm text-warning">{netport ? "Excise duty has to be worked out with the provider first. Confirm it below, under ISPs." : "NetPort checks excise duty with you before you can start. Save, then contact NetPort."}</p>}
      {hotspot && <Choice<"each" | "leave_out"> name="hotspot" label="Hotspot sales" hint="Small sales to people who pay at the hotspot." value={f.hotspotSales} options={[["each", "An invoice for each sale"], ["leave_out", "Leave them out, I report them another way"]]} disabled={!canManage} onChange={(v) => set({ hotspotSales: v })} />}
      {canManage && <Button type="submit" disabled={!pinOk || save.isPending}>{save.isPending ? "Saving…" : "Save"}</Button>}
    </form>
  );
}

const CLASS_HINT = "The number on the right is KRA's item group, 8 digits. The usual one is filled in";
function Codes({ client, canManage, vat }: { client: TaxSellerApi; canManage: boolean; vat: boolean | null }) {
  // Code D belongs to a business outside VAT, and only to that one.
  const codes = Object.entries(CODE_NAMES).filter(([c]) => vat === null || (c === "D") === !vat);
  const qc = useQueryClient();
  const key = [client.base, "lines"];
  const q = useQuery({ queryKey: key, queryFn: client.lines });
  const [changed, setChanged] = useState<Record<string, Partial<Pick<TaxLine, "taxCode" | "classCode">>>>({});
  const rows = (q.data ?? []).map((l) => ({ ...l, ...changed[l.key] }));
  const ready = rows.filter((r) => changed[r.key] && r.taxCode && /^\d{8}$/.test(r.classCode));
  const bad = rows.some((r) => changed[r.key] && !/^\d{8}$/.test(r.classCode));
  const save = useMutation({
    mutationFn: () => client.saveLines(ready.map((r) => ({ key: r.key, taxCode: r.taxCode!, classCode: r.classCode }))),
    onSuccess: (data) => { qc.setQueryData(key, data); setChanged({}); void qc.invalidateQueries({ queryKey: [client.base] }); void qc.invalidateQueries({ queryKey: ["platform", "tax"] }); toast.success("Tax codes saved"); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const set = (k: string, p: Partial<Pick<TaxLine, "taxCode" | "classCode">>) => setChanged((o) => ({ ...o, [k]: { ...o[k], ...p } }));
  if (q.isLoading) return <Skeleton className="h-32" />;
  if (q.isError) return <p className="text-sm text-danger">{errorMessage(q.error)}</p>;
  const open = rows.filter((r) => !r.taxCode);
  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">Prices stay the same: the tax is inside the price the customer already pays. Invoices made earlier keep their code.</p>
      {canManage && open.length > 1 && (
        <div className="max-w-sm space-y-1.5">
          <Label htmlFor="tax-all">The same for all {open.length} that have none</Label>
          <select id="tax-all" className={SELECT} value="" onChange={(e) => open.forEach((r) => set(r.key, { taxCode: e.target.value as TaxCode }))}>
            <option value="" disabled>Choose a tax code</option>
            {codes.map(([c, name]) => <option key={c} value={c}>{name}</option>)}
          </select>
        </div>
      )}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {rows.map((r) => (
          <li key={r.key} className="grid items-center gap-2 p-3 sm:grid-cols-[minmax(0,1fr)_15rem_8rem]">
            <span className="min-w-0"><span className="block break-words font-medium">{r.name}</span>{!r.active && <span className="text-xs text-muted-foreground">No longer sold</span>}</span>
            <select className={SELECT} disabled={!canManage} aria-label={`Tax code of ${r.name}`} value={r.taxCode ?? ""} onChange={(e) => set(r.key, { taxCode: e.target.value as TaxCode })}>
              <option value="" disabled>Choose a tax code</option>
              {codes.map(([c, name]) => <option key={c} value={c}>{name}</option>)}
            </select>
            <Input className="font-mono" disabled={!canManage} inputMode="numeric" maxLength={8} aria-label={`KRA item group of ${r.name}`} title={CLASS_HINT} value={r.classCode} onChange={(e) => set(r.key, { classCode: e.target.value.replace(/\D/g, "") })} />
          </li>
        ))}
      </ul>
      <p className={bad ? "text-sm font-medium text-danger" : "text-xs text-muted-foreground"}>{CLASS_HINT}.</p>
      {canManage && <Button disabled={!ready.length || bad || save.isPending} onClick={() => save.mutate()}>{save.isPending ? "Saving…" : ready.length ? `Save ${ready.length}` : "Save"}</Button>}
    </div>
  );
}

const PAPERS: [TaxStep, string, string][] = [
  ["accountant", "My accountant agreed to these tax codes", "Show them this page. They also say how to treat discounts and refunds."],
  ["kra_signup", "I am signed up for eTIMS at KRA", "On eTIMS at kra.go.ke, for the same KRA PIN as above."],
  ["agreement", "I signed with the tax invoice provider", "They send invoices to KRA for you and give you the keys for the next steps."],
];
function Papers({ client, overview, canManage }: Props) {
  const saved = useTaxSave(client);
  const m = useMutation({ mutationFn: (v: { step: TaxStep; done: boolean }) => client.saveStep(v.step, v.done), onSuccess: saved, onError: (e) => toast.error(errorMessage(e)) });
  return (
    <ul className="space-y-3">
      {PAPERS.map(([step, label, hint]) => (
        <li key={step} className="flex items-start gap-3">
          <Checkbox id={`tax-${step}`} className="mt-1" disabled={!canManage || m.isPending} checked={!!overview.steps[step]} onCheckedChange={(v) => m.mutate({ step, done: v === true })} />
          <div><Label htmlFor={`tax-${step}`}>{label}</Label><p className="text-sm text-muted-foreground">{hint}</p>{overview.steps[step] && <p className="text-xs text-muted-foreground">Ticked by {overview.steps[step]}</p>}</div>
        </li>
      ))}
    </ul>
  );
}

function Connect({ client, overview, canManage, want, tested }: Props & { want: "test" | "live"; tested: boolean }) {
  const saved = useTaxSave(client);
  const qc = useQueryClient();
  const c = overview.connection;
  const [key, setKey] = useState("");
  const connect = useMutation({ mutationFn: () => client.connect(want, key.trim()), onSuccess: (o) => { setKey(""); saved(o); toast.success("Connected"); }, onError: (e) => toast.error(errorMessage(e)) });
  const off = useMutation({ mutationFn: client.disconnect, onSuccess: (o) => { saved(o); toast.success("Disconnected"); }, onError: (e) => toast.error(errorMessage(e)) });
  const test = useMutation({
    mutationFn: client.sendTest,
    onSuccess: (d) => { void qc.invalidateQueries({ queryKey: [client.base] }); if (d.status === "accepted") toast.success("The test invoice was accepted"); else if (d.status === "refused") toast.error(d.problem ?? "The test invoice was refused"); else toast.info("The test invoice is on its way. Look again in a minute."); },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const here = c.environment === want;
  const blocked = want === "live" && !tested;
  return (
    <div className="space-y-4">
      {want === "live" && <p className="text-sm text-muted-foreground">{blocked ? "First let one test invoice be accepted, in the step above." : "This alone sends nothing. Tax invoices start when you switch them on."}</p>}
      {here && <p className="break-words text-sm">Connected to {c.provider}{c.businessName ? ` as ${c.businessName}` : ""}, with the {want} key ending in <span className="font-mono">{c.keyEnding}</span>.</p>}
      {here && c.problem && <p className="rounded-lg bg-danger-soft px-3 py-2 text-sm text-danger">{c.problem}</p>}
      {canManage && !blocked && (!here || c.problem) && (
        <form className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); connect.mutate(); }}>
          <div className="min-w-0 flex-1 basis-60 space-y-1.5">
            <Label htmlFor={`tax-key-${want}`}>{want === "test" ? "Test key" : "Real key"} from {c.provider}</Label>
            <Input id={`tax-key-${want}`} type="password" autoComplete="off" spellCheck={false} maxLength={500} value={key} onChange={(e) => setKey(e.target.value)} />
          </div>
          <Button type="submit" disabled={key.trim().length < 10 || connect.isPending}>{connect.isPending ? "Checking…" : "Connect"}</Button>
        </form>
      )}
      {canManage && here && (
        <div className="flex flex-wrap gap-2">
          {want === "test" && <Button disabled={test.isPending} variant={tested ? "outline" : "default"} onClick={() => test.mutate()}>{test.isPending ? "Sending…" : tested ? "Send another test" : "Send a test invoice"}</Button>}
          <Button variant="ghost" disabled={off.isPending || overview.mode === "automatic"} onClick={() => off.mutate()}>Disconnect</Button>
        </div>
      )}
      {canManage && <p className="text-xs text-muted-foreground">The key is locked away and never shown again.</p>}
    </div>
  );
}
