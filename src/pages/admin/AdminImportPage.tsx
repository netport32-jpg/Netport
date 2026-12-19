import { useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, ArrowLeft, CheckCircle2, Download, FileSpreadsheet, History, Loader2, RotateCcw, Save, Trash2, Upload, Users, Wallet } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { DEFAULT_MAPPING, buildPayload, displaySample, fitColumns, isDateField, issuesCsv, mappingFits, missingRequired, needsDefaultRouter, samplesFor, unmatchedPlans } from "@/components/admin/imports/import-logic";
import { adminApi } from "@/lib/admin-api";
import { downloadText, errorMessage } from "@/lib/api";
import { importsApi, type DryRunResult, type ImportFieldDef, type ImportMapping, type ImportRun, type ImportTarget, type RowIssue } from "@/lib/import-api";
import { routerApi } from "@/lib/router-api";
import { readSpreadsheet, SpreadsheetError, type Sheet } from "@/lib/spreadsheet";
import { usePermissions } from "@/hooks/use-permissions";
import { toast } from "@/hooks/use-toast";

const NONE = "__none";
const STEPS = ["File", "Columns", "Check", "Done"] as const;
const DATE_FORMATS: Record<ImportMapping["dateFormat"], string> = { dmy: "Day/month/year (31/12/2026)", mdy: "Month/day/year (12/31/2026)", ymd: "Year-month-day (2026-12-31)" };
const TARGETS: Record<ImportTarget, { title: string; text: string; icon: typeof Users }> = {
  customers: { title: "Customers", text: "Contacts, packages, paid-until dates, PPPoE/hotspot logins, balances and your custom fields.", icon: Users },
  payments: { title: "Payment history", text: "Past payments from the old system, kept as a read-only record on each customer. Import customers first.", icon: Wallet },
};
const when = (iso: string) => new Date(iso).toLocaleString("en-KE", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

interface Loaded {
  sheet: Sheet;
  fileName: string;
  fields: ImportFieldDef[];
}

/** Mapping importer (MASTER_PLAN §25.1): bring an ISP's customers over from a spreadsheet. */
export default function AdminImportPage() {
  return (
    <div className="space-y-6">
      <div>
        <Link to="/admin/customers" className="inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft className="h-4 w-4" /> Customers
        </Link>
        <h1 className="mt-1 text-2xl font-semibold tracking-tight">Import</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          Move customers over from your old system or a spreadsheet. Nothing is sent to customers, re-importing the same file adds no duplicates, and you can undo an import for 24 hours.
        </p>
      </div>
      <Tabs defaultValue="new">
        <TabsList>
          <TabsTrigger value="new"><Upload className="mr-1 h-4 w-4" /> New import</TabsTrigger>
          <TabsTrigger value="history"><History className="mr-1 h-4 w-4" /> History</TabsTrigger>
        </TabsList>
        <TabsContent value="new" className="mt-4">
          <ImportWizard />
        </TabsContent>
        <TabsContent value="history" className="mt-4">
          <ImportHistory />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function Stepper({ step }: { step: number }) {
  return (
    <ol className="flex flex-wrap items-center gap-2 text-sm" aria-label="Import steps">
      {STEPS.map((s, i) => (
        <li key={s} className="flex items-center gap-2" aria-current={i === step ? "step" : undefined}>
          <span className={`grid h-6 w-6 place-items-center rounded-full text-xs font-semibold ${i < step ? "bg-primary text-primary-foreground" : i === step ? "border-2 border-primary text-primary" : "border border-border text-muted-foreground"}`}>
            {i < step ? "✓" : i + 1}
          </span>
          <span className={i === step ? "font-medium" : "text-muted-foreground"}>{s}</span>
          {i < STEPS.length - 1 && <span className="mx-1 h-px w-6 bg-border" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

function ImportWizard() {
  const qc = useQueryClient();
  const { can } = usePermissions();
  const [step, setStep] = useState(0);
  const [target, setTarget] = useState<ImportTarget>("customers");
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>(DEFAULT_MAPPING);
  const [dry, setDry] = useState<DryRunResult | null>(null);
  const [result, setResult] = useState<(ImportRun & { errors: RowIssue[] }) | null>(null);
  const [reading, setReading] = useState(false);
  const [saveName, setSaveName] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);

  const plans = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans });
  const routers = useQuery({ queryKey: ["admin", "nas"], queryFn: routerApi.listNas, enabled: can("network.view") });
  const saved = useQuery({ queryKey: ["admin", "import-mappings", target], queryFn: () => importsApi.mappings(target) });

  const labelOf = (key: string) => loaded?.fields.find((f) => f.key === key)?.label ?? key;
  const reset = () => {
    setStep(0);
    setLoaded(null);
    setDry(null);
    setResult(null);
    setMapping(DEFAULT_MAPPING);
  };

  const onFile = async (file: File | undefined) => {
    if (!file) return;
    setReading(true);
    try {
      const sheet = await readSpreadsheet(file);
      const f = await importsApi.fields(target, sheet.headers);
      // A saved mapping that fits this file beats guessing; otherwise start from the guess.
      const fit = saved.data?.find((m) => mappingFits(m, sheet.headers));
      setMapping(fit ? { ...DEFAULT_MAPPING, ...fit.mapping, columns: fitColumns(fit.mapping.columns, sheet.headers) } : { ...DEFAULT_MAPPING, columns: f.guess });
      if (fit) setSaveName(fit.name);
      setLoaded({ sheet, fileName: file.name, fields: [...f.fields, ...f.customFields] });
      setStep(1);
      if (sheet.truncated) toast({ title: `Only the first ${sheet.rows.length.toLocaleString()} rows will be imported`, description: `${sheet.truncated.toLocaleString()} more rows: split the file and import the rest next.`, variant: "destructive" });
      else if (fit) toast({ title: `Using your saved “${fit.name}” columns` });
    } catch (e) {
      toast({ title: "Couldn't read that file", description: e instanceof SpreadsheetError ? e.message : errorMessage(e), variant: "destructive" });
    } finally {
      setReading(false);
    }
  };

  const check = useMutation({
    mutationFn: () => importsApi.dryRun(buildPayload(loaded!.sheet, target, loaded!.fileName, mapping)),
    onSuccess: (r) => {
      setDry(r);
      setStep(2);
    },
    onError: (e) => toast({ title: "Check failed", description: errorMessage(e), variant: "destructive" }),
  });
  const run = useMutation({
    mutationFn: () => importsApi.run(buildPayload(loaded!.sheet, target, loaded!.fileName, mapping)),
    onSuccess: (r) => {
      setResult(r);
      setStep(3);
      void qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      void qc.invalidateQueries({ queryKey: ["admin", "imports"] });
    },
    onError: (e) => toast({ title: "Import failed", description: errorMessage(e), variant: "destructive" }),
  });
  const saveMapping = useMutation({
    mutationFn: () => importsApi.saveMapping(saveName.trim(), target, buildPayload(loaded!.sheet, target, loaded!.fileName, mapping).mapping),
    onSuccess: (m) => {
      void qc.invalidateQueries({ queryKey: ["admin", "import-mappings"] });
      toast({ title: `Columns saved as “${m.name}”`, description: "Used automatically next time a file has the same columns." });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });

  return (
    <div className="space-y-6">
      <Stepper step={step} />

      {step === 0 && (
        <section className="space-y-5">
          <div className="grid gap-3 md:grid-cols-2" role="radiogroup" aria-label="What are you importing?">
            {(Object.keys(TARGETS) as ImportTarget[]).map((t) => {
              const T = TARGETS[t];
              return (
                <button
                  key={t}
                  type="button"
                  role="radio"
                  aria-checked={target === t}
                  onClick={() => setTarget(t)}
                  className={`flex gap-3 rounded-xl border p-4 text-left transition ${target === t ? "border-primary bg-primary-soft ring-1 ring-primary" : "border-border bg-card hover:bg-accent"}`}
                >
                  <T.icon className="mt-0.5 h-5 w-5 shrink-0 text-primary" />
                  <span>
                    <span className="block font-semibold">{T.title}</span>
                    <span className="block text-sm text-muted-foreground">{T.text}</span>
                  </span>
                </button>
              );
            })}
          </div>
          <div
            className="flex flex-col items-center gap-3 rounded-xl border-2 border-dashed border-border bg-card px-6 py-10 text-center"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              void onFile(e.dataTransfer.files?.[0]);
            }}
          >
            <FileSpreadsheet className="h-10 w-10 text-muted-foreground" />
            <div>
              <p className="font-medium">Drop an Excel (.xlsx) or CSV file here</p>
              <p className="text-sm text-muted-foreground">Up to 10,000 rows. The first row should be the column names. The file is read in your browser.</p>
            </div>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx,.txt,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = "";
                void onFile(f);
              }}
            />
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={() => fileRef.current?.click()} disabled={reading}>
                {reading ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Upload className="mr-1 h-4 w-4" />}
                {reading ? "Reading…" : "Choose file"}
              </Button>
              <a href={`/templates/${target === "customers" ? "customers" : "payments"}-import.csv`} download>
                <Button type="button" variant="ghost"><Download className="mr-1 h-4 w-4" /> Example file</Button>
              </a>
            </div>
          </div>
        </section>
      )}

      {step === 1 && loaded && (
        <MappingStep
          loaded={loaded}
          target={target}
          mapping={mapping}
          setMapping={setMapping}
          plans={plans.data ?? []}
          routers={routers.data ?? []}
          canSeeRouters={can("network.view")}
          saveName={saveName}
          setSaveName={setSaveName}
          onSave={() => saveMapping.mutate()}
          saving={saveMapping.isPending}
          onBack={reset}
          onNext={() => check.mutate()}
          checking={check.isPending}
        />
      )}

      {step === 2 && dry && loaded && (
        <section className="space-y-5">
          <div className="grid gap-3 sm:grid-cols-3">
            <Stat label={target === "customers" ? "Will be added" : "Payments to add"} value={dry.willCreate} tone="good" />
            <Stat label="Already in NetPort (skipped)" value={dry.willSkip} />
            <Stat label="Rows with problems" value={new Set(dry.errors.map((e) => e.row)).size} tone={dry.errorCount ? "warn" : undefined} />
          </div>
          {dry.errorCount > 0 && (
            <IssueTable
              title="Problems"
              note="These rows will be left out. Fix them in your file and import it again: rows already imported are skipped."
              issues={dry.errors}
              total={dry.errorCount}
              labelOf={labelOf}
              onDownload={() => downloadText("import-problems.csv", issuesCsv(dry.errors, labelOf))}
            />
          )}
          {dry.preview.length > 0 && <Preview target={target} rows={dry.preview} />}
          {dry.skipped.length > 0 && (
            <details className="rounded-lg border border-border bg-card p-3 text-sm">
              <summary className="cursor-pointer font-medium">Skipped rows ({dry.willSkip})</summary>
              <ul className="mt-2 space-y-1 text-muted-foreground">
                {dry.skipped.slice(0, 50).map((s) => (
                  <li key={`${s.row}-${s.field}`}>Row {s.row}: {s.message}</li>
                ))}
              </ul>
            </details>
          )}
          <div className="flex flex-wrap justify-between gap-2">
            <Button variant="ghost" onClick={() => setStep(1)}><ArrowLeft className="mr-1 h-4 w-4" /> Back to columns</Button>
            <Button disabled={!dry.willCreate || run.isPending} onClick={() => run.mutate()}>
              {run.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
              {run.isPending ? "Importing…" : `Import ${dry.willCreate.toLocaleString()} ${target === "customers" ? (dry.willCreate === 1 ? "customer" : "customers") : dry.willCreate === 1 ? "payment" : "payments"}`}
            </Button>
          </div>
        </section>
      )}

      {step === 3 && result && (
        <section className="space-y-5">
          <div className="flex items-start gap-3 rounded-xl border border-border bg-card p-5">
            <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" />
            <div className="space-y-1">
              <p className="text-lg font-semibold">
                {result.createdCount.toLocaleString()} {target === "customers" ? "customers" : "payments"} imported
              </p>
              <p className="text-sm text-muted-foreground">
                {result.skippedCount ? `${result.skippedCount.toLocaleString()} already there. ` : ""}
                {result.errorCount ? `${result.errorCount.toLocaleString()} problems left out. ` : ""}
                No SMS was sent. You can undo this import from History until {when(new Date(new Date(result.createdAt).getTime() + 86_400_000).toISOString())}.
              </p>
            </div>
          </div>
          {result.errors.length > 0 && (
            <IssueTable title="Left out" issues={result.errors} total={result.errorCount} labelOf={labelOf} onDownload={async () => downloadText("import-problems.csv", await importsApi.errorsCsv(result.id))} />
          )}
          <div className="flex flex-wrap gap-2">
            {target === "customers" && (
              <Link to="/admin/customers"><Button>View customers</Button></Link>
            )}
            <Button variant="outline" onClick={reset}>Import another file</Button>
          </div>
        </section>
      )}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone?: "good" | "warn" }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <p className="text-sm text-muted-foreground">{label}</p>
      <p className={`text-2xl font-semibold tabular-nums ${tone === "good" ? "text-success" : tone === "warn" ? "text-warning" : ""}`}>{value.toLocaleString()}</p>
    </div>
  );
}

function MappingStep(p: {
  loaded: Loaded;
  target: ImportTarget;
  mapping: ImportMapping;
  setMapping: (m: ImportMapping) => void;
  plans: { id: string; name: string }[];
  routers: { id: string; name: string }[];
  canSeeRouters: boolean;
  saveName: string;
  setSaveName: (s: string) => void;
  onSave: () => void;
  saving: boolean;
  onBack: () => void;
  onNext: () => void;
  checking: boolean;
}) {
  const { loaded, mapping: m, setMapping } = p;
  const { sheet, fields } = loaded;
  const setColumn = (key: string, header: string) => {
    const columns = { ...m.columns };
    if (header === NONE) delete columns[key];
    else columns[key] = header;
    setMapping({ ...m, columns });
  };
  const missing = missingRequired(fields, m.columns);
  const unmatched = useMemo(() => unmatchedPlans(sheet, m.columns.plan, p.plans.map((x) => x.name)), [sheet, m.columns.plan, p.plans]);
  const needRouter = needsDefaultRouter(p.target, m);
  const usedHeaders = new Set(Object.values(m.columns));
  const unused = sheet.headers.filter((h) => !usedHeaders.has(h));
  const blocked = missing.length > 0 || needRouter;

  return (
    <section className="space-y-5">
      <p className="text-sm text-muted-foreground">
        <span className="font-medium text-foreground">{loaded.fileName}</span>: {sheet.rows.length.toLocaleString()} rows, {sheet.headers.length} columns. Match each NetPort field to a column in your file; we guessed where we could.
      </p>

      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-[32%]">NetPort field</TableHead>
              <TableHead className="w-[30%]">Column in your file</TableHead>
              <TableHead>Example values</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {fields.map((f) => {
              const header = m.columns[f.key];
              const samples = samplesFor(sheet, header).map((v) => displaySample(v, isDateField(f)));
              return (
                <TableRow key={f.key}>
                  <TableCell>
                    <span className="font-medium">{f.label}</span>
                    {f.required && <span className="ml-1 text-destructive" aria-label="required">*</span>}
                    {f.key.startsWith("custom.") && <Badge variant="outline" className="ml-2 text-[10px]">Custom</Badge>}
                    {f.hint && <p className="text-xs text-muted-foreground">{f.hint}</p>}
                  </TableCell>
                  <TableCell>
                    <Select value={header ?? NONE} onValueChange={(v) => setColumn(f.key, v)}>
                      <SelectTrigger aria-label={`Column for ${f.label}`} className={f.required && !header ? "border-destructive" : ""}>
                        <SelectValue />
                      </SelectTrigger>
                      <SelectContent>
                        <SelectItem value={NONE}>Not in my file</SelectItem>
                        {sheet.headers.map((h) => (
                          <SelectItem key={h} value={h}>{h}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                  </TableCell>
                  <TableCell className="max-w-[18rem] truncate text-sm text-muted-foreground" title={samples.join(", ")}>
                    {samples.length ? samples.join(", ") : header ? "(empty)" : ""}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>
      {unused.length > 0 && <p className="text-xs text-muted-foreground">Not imported: {unused.join(", ")}. Add a custom field in Settings to keep any of these.</p>}

      <div className="grid gap-4 rounded-xl border border-border bg-card p-4 md:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="source">Old system name</Label>
          <Input id="source" placeholder="e.g. Splynx, Excel" maxLength={40} value={m.sourceSystem ?? ""} onChange={(e) => setMapping({ ...m, sourceSystem: e.target.value })} />
          <p className="text-xs text-muted-foreground">Shown next to old IDs and opening balances.</p>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="opt-dates">Dates in your file</Label>
          <Select value={m.dateFormat} onValueChange={(v) => setMapping({ ...m, dateFormat: v as ImportMapping["dateFormat"] })}>
            <SelectTrigger id="opt-dates"><SelectValue /></SelectTrigger>
            <SelectContent>{Object.entries(DATE_FORMATS).map(([k, l]) => <SelectItem key={k} value={k}>{l}</SelectItem>)}</SelectContent>
          </Select>
        </div>
        {p.target === "customers" && m.columns.balance && (
          <div className="space-y-1.5">
            <Label htmlFor="opt-balance">A positive balance means</Label>
            <Select value={m.balanceMeaning} onValueChange={(v) => setMapping({ ...m, balanceMeaning: v as ImportMapping["balanceMeaning"] })}>
              <SelectTrigger id="opt-balance"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="credit">They have credit with you</SelectItem>
                <SelectItem value="owed">They owe you</SelectItem>
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">Credit goes to their wallet; what they owe becomes an invoice.</p>
          </div>
        )}
        {p.target === "customers" && m.columns.username && (
          <>
            <div className="space-y-1.5">
              <Label htmlFor="opt-router">Router for these services{needRouter && <span className="ml-1 text-destructive">*</span>}</Label>
              {p.canSeeRouters ? (
                <Select value={m.defaultNasId ?? NONE} onValueChange={(v) => setMapping({ ...m, defaultNasId: v === NONE ? undefined : v })}>
                  <SelectTrigger id="opt-router" className={needRouter ? "border-destructive" : ""}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>{m.columns.router ? "From the Router column" : "Choose a router"}</SelectItem>
                    {p.routers.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              ) : (
                <p className="text-sm text-muted-foreground">You need access to Network to choose a router.</p>
              )}
              <p className="text-xs text-muted-foreground">{m.columns.router ? "Used for rows whose Router cell is empty." : "Services log in through this router."}</p>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="opt-type">Service type when not given</Label>
              <Select value={m.defaultServiceType} onValueChange={(v) => setMapping({ ...m, defaultServiceType: v as ImportMapping["defaultServiceType"] })}>
                <SelectTrigger id="opt-type"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="pppoe">PPPoE</SelectItem>
                  <SelectItem value="hotspot">Hotspot</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </>
        )}
      </div>

      {unmatched.length > 0 && (
        <div className="space-y-3 rounded-xl border border-warning/40 bg-warning/5 p-4">
          <p className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4 text-warning" /> Packages with different names</p>
          <p className="text-sm text-muted-foreground">Match each of their package names to one of yours. Rows left unmatched are reported as problems.</p>
          <div className="grid gap-2 md:grid-cols-2">
            {unmatched.slice(0, 40).map((u) => (
              <div key={u.name} className="flex items-center gap-2">
                <span className="w-1/2 truncate text-sm" title={u.name}>
                  {u.name} <span className="text-muted-foreground">({u.count})</span>
                </span>
                <Select value={m.planMap[u.name] ?? NONE} onValueChange={(v) => {
                  const planMap = { ...m.planMap };
                  if (v === NONE) delete planMap[u.name];
                  else planMap[u.name] = v;
                  setMapping({ ...m, planMap });
                }}>
                  <SelectTrigger aria-label={`Package for ${u.name}`} className="w-1/2"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NONE}>Not matched</SelectItem>
                    {p.plans.map((pl) => <SelectItem key={pl.id} value={pl.id}>{pl.name}</SelectItem>)}
                  </SelectContent>
                </Select>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="flex flex-wrap items-end gap-2 rounded-xl border border-border p-4">
        <div className="min-w-[14rem] flex-1 space-y-1.5">
          <Label htmlFor="mapping-name">Save these columns for next time</Label>
          <Input id="mapping-name" placeholder="e.g. Splynx export" maxLength={60} value={p.saveName} onChange={(e) => p.setSaveName(e.target.value)} />
        </div>
        <Button variant="outline" disabled={p.saveName.trim().length < 2 || p.saving} onClick={p.onSave}>
          <Save className="mr-1 h-4 w-4" /> {p.saving ? "Saving…" : "Save"}
        </Button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button variant="ghost" onClick={p.onBack}><ArrowLeft className="mr-1 h-4 w-4" /> Choose another file</Button>
        <div className="flex items-center gap-3">
          {blocked && (
            <span className="text-sm text-destructive">
              {missing.length ? `Choose the column for ${missing.map((f) => f.label).join(" and ")}` : "Choose the router for these services"}
            </span>
          )}
          <Button disabled={blocked || p.checking} onClick={p.onNext}>
            {p.checking && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            {p.checking ? "Checking…" : "Check the file"}
          </Button>
        </div>
      </div>
    </section>
  );
}

function IssueTable({ title, note, issues, total, labelOf, onDownload }: { title: string; note?: string; issues: RowIssue[]; total: number; labelOf: (k: string) => string; onDownload: () => void | Promise<void> }) {
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h2 className="text-lg font-semibold">{title}</h2>
          {note && <p className="text-sm text-muted-foreground">{note}</p>}
        </div>
        <Button variant="outline" size="sm" onClick={() => void onDownload()}><Download className="mr-1 h-4 w-4" /> Download list</Button>
      </div>
      <div className="max-h-80 overflow-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead className="w-20">Row</TableHead>
              <TableHead className="w-48">Column</TableHead>
              <TableHead>Problem</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {issues.slice(0, 200).map((e, i) => (
              <TableRow key={`${e.row}-${e.field}-${i}`}>
                <TableCell className="tabular-nums">{e.row}</TableCell>
                <TableCell>{e.field ? labelOf(e.field) : ""}</TableCell>
                <TableCell>{e.message}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      {total > 200 && <p className="text-xs text-muted-foreground">Showing 200 of {total.toLocaleString()}; download the list for all of them.</p>}
    </div>
  );
}

function Preview({ target, rows }: { target: ImportTarget; rows: Record<string, unknown>[] }) {
  const kes = (n: unknown) => `KES ${Number(n).toLocaleString("en-KE")}`;
  const date = (v: unknown) => (v ? new Date(String(v)).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" }) : "—");
  const cols: { label: string; get: (r: Record<string, unknown>) => string }[] =
    target === "customers"
      ? [
          { label: "Row", get: (r) => String(r.row) },
          { label: "Name", get: (r) => String(r.fullName) },
          { label: "Phone", get: (r) => String(r.phone) },
          { label: "Package", get: (r) => (r.plan as string) ?? "—" },
          { label: "Paid until", get: (r) => date(r.expiresAt) },
          { label: "Login", get: (r) => (r.username ? `${String(r.username)} (${String(r.serviceType)})` : "—") },
          { label: "Balance", get: (r) => (r.balance ? (Number(r.balance) > 0 ? `${kes(r.balance)} credit` : `${kes(-Number(r.balance))} owed`) : "—") },
        ]
      : [
          { label: "Row", get: (r) => String(r.row) },
          { label: "Amount", get: (r) => kes(r.amount) },
          { label: "Paid", get: (r) => date(r.paidAt) },
          { label: "Reference", get: (r) => (r.reference as string) ?? "—" },
        ];
  return (
    <div className="space-y-2">
      <h2 className="text-lg font-semibold">First rows, as they will be imported</h2>
      <div className="overflow-x-auto rounded-lg border border-border">
        <Table>
          <TableHeader>
            <TableRow>{cols.map((c) => <TableHead key={c.label}>{c.label}</TableHead>)}</TableRow>
          </TableHeader>
          <TableBody>
            {rows.map((r) => (
              <TableRow key={String(r.row)}>{cols.map((c) => <TableCell key={c.label} className="whitespace-nowrap">{c.get(r)}</TableCell>)}</TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

function ImportHistory() {
  const qc = useQueryClient();
  const runs = useQuery({ queryKey: ["admin", "imports"], queryFn: importsApi.list });
  const mappings = useQuery({ queryKey: ["admin", "import-mappings", "all"], queryFn: () => importsApi.mappings() });
  const [confirm, setConfirm] = useState<ImportRun | null>(null);
  const undo = useMutation({
    mutationFn: (id: string) => importsApi.undo(id),
    onSuccess: (r) => {
      setConfirm(null);
      void qc.invalidateQueries({ queryKey: ["admin", "imports"] });
      void qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      toast({
        title: `Import undone: ${r.removed.toLocaleString()} removed`,
        description: r.kept.length ? `${r.kept.length} kept because they have paid, signed in or connected since (${r.kept.slice(0, 3).map((k) => k.accountNumber).join(", ")}${r.kept.length > 3 ? "…" : ""}).` : undefined,
      });
    },
    onError: (e) => toast({ title: "Couldn't undo", description: errorMessage(e), variant: "destructive" }),
  });
  const removeMapping = useMutation({
    mutationFn: (id: string) => importsApi.deleteMapping(id),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ["admin", "import-mappings"] }),
    onError: (e) => toast({ title: "Couldn't delete", description: errorMessage(e), variant: "destructive" }),
  });

  if (runs.isLoading) return <Skeleton className="h-40 w-full" />;
  return (
    <div className="space-y-8">
      {!runs.data?.length ? (
        <EmptyState icon={History} title="No imports yet" description="Imports you run show here, with their problem lists and an undo for 24 hours." />
      ) : (
        <div className="overflow-x-auto rounded-lg border border-border">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>File</TableHead>
                <TableHead className="text-right">Added</TableHead>
                <TableHead className="text-right">Skipped</TableHead>
                <TableHead className="text-right">Problems</TableHead>
                <TableHead>Status</TableHead>
                <TableHead className="text-right">Actions</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {runs.data.map((r) => (
                <TableRow key={r.id}>
                  <TableCell className="whitespace-nowrap">{when(r.createdAt)}</TableCell>
                  <TableCell>
                    <span className="block max-w-[16rem] truncate" title={r.fileName ?? ""}>{r.fileName ?? "—"}</span>
                    <span className="text-xs text-muted-foreground">{r.target === "customers" ? "Customers" : "Payment history"}{r.sourceSystem ? ` · ${r.sourceSystem}` : ""}</span>
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{r.createdCount.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.skippedCount.toLocaleString()}</TableCell>
                  <TableCell className="text-right tabular-nums">{r.errorCount.toLocaleString()}</TableCell>
                  <TableCell>
                    <Badge variant={r.status === "completed" ? "secondary" : "outline"}>{r.status === "completed" ? "Done" : r.status === "undone" ? "Undone" : r.completedAt ? "Failed" : "Running"}</Badge>
                  </TableCell>
                  <TableCell className="space-x-1 whitespace-nowrap text-right">
                    {r.errorCount + r.skippedCount > 0 && (
                      <Button size="sm" variant="ghost" onClick={async () => {
                        try {
                          downloadText(`import-problems-${r.createdAt.slice(0, 10)}.csv`, await importsApi.errorsCsv(r.id));
                        } catch (e) {
                          toast({ title: "Couldn't download", description: errorMessage(e), variant: "destructive" });
                        }
                      }}>
                        <Download className="mr-1 h-4 w-4" /> Problems
                      </Button>
                    )}
                    {r.canUndo && (
                      <Button size="sm" variant="outline" onClick={() => setConfirm(r)}><RotateCcw className="mr-1 h-4 w-4" /> Undo</Button>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}

      {!!mappings.data?.length && (
        <section className="space-y-2">
          <h2 className="text-lg font-semibold">Saved columns</h2>
          <ul className="divide-y divide-border rounded-lg border border-border">
            {mappings.data.map((m) => (
              <li key={m.id} className="flex items-center gap-3 px-3 py-2">
                <span className="flex-1">
                  <span className="font-medium">{m.name}</span>{" "}
                  <span className="text-xs text-muted-foreground">{m.target === "customers" ? "Customers" : "Payment history"} · {Object.keys(m.mapping.columns).length} columns</span>
                </span>
                <Button size="icon" variant="ghost" aria-label={`Delete ${m.name}`} disabled={removeMapping.isPending} onClick={() => removeMapping.mutate(m.id)}>
                  <Trash2 className="h-4 w-4" />
                </Button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <AlertDialog open={!!confirm} onOpenChange={(o) => !o && setConfirm(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Undo this import?</AlertDialogTitle>
            <AlertDialogDescription>
              {confirm?.target === "customers"
                ? `Removes the ${confirm.createdCount.toLocaleString()} customers it added, with their services, opening balances and imported payment history. Anyone who has paid, signed in or connected since is kept.`
                : `Removes the ${confirm?.createdCount.toLocaleString()} payment records it added.`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              disabled={undo.isPending}
              onClick={(e) => {
                e.preventDefault();
                if (confirm) undo.mutate(confirm.id);
              }}
            >
              {undo.isPending ? "Undoing…" : "Undo import"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
