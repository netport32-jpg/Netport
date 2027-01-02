import { useEffect, useState } from "react";
import { useMutation, useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import { urlEnum } from "@/lib/format";
import { Search, Eye, Plus, ChevronLeft, ChevronRight, Upload } from "lucide-react";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow,
} from "@/components/ui/table";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import { adminApi, type CustomerInput } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { Checkbox } from "@/components/ui/checkbox";
import { CustomerFilterFields } from "@/components/admin/customers/CustomerFilterFields";
import { BULK_MAX, type CustomerFilters } from "@/lib/bulk-api";
import { CustomFieldInputs } from "@/components/admin/customers/CustomFields";
import { missingRequiredCustom, useCustomerFields, valuesFrom, type CustomDraft } from "@/components/admin/customers/custom-field-values";
import { formatCustomValue } from "@/lib/import-api";
import type { AccountStatus } from "@/lib/types";

const PAGE_SIZE = 25;
const NO_PLAN = "none";

export default function AdminCustomersPage() {
  const navigate = useNavigate();
  const { can } = useAdminPermissions();
  const canEdit = can("customers.edit");
  const canImport = can("customers.import");
  // Links from the Overview and the search box arrive with ?q= / ?status=.
  const [params] = useSearchParams();
  const [q, setQ] = useState(params.get("q") ?? "");
  const [search, setSearch] = useState(params.get("q") ?? "");
  const [filter, setFilter] = useState<CustomerFilters>(() => {
    const status = urlEnum<AccountStatus | "all">(params.get("status"), "all");
    return status === "all" ? {} : { status };
  });
  const canBulk = can("customers.bulk");
  // Kept while turning pages, so people on different pages can be chosen together.
  const [ticked, setTicked] = useState<Set<string>>(new Set());
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    const t = setTimeout(() => { setSearch(q.trim()); setPage(1); }, 300);
    return () => clearTimeout(t);
  }, [q]);

  const { data, isLoading, error } = useQuery({
    queryKey: ["admin", "customers", { search, ...filter, page }],
    queryFn: () => adminApi.pageCustomers({ search: search || undefined, ...filter, page, limit: PAGE_SIZE }),
    placeholderData: keepPreviousData,
  });
  const rows = data?.data;
  const meta = data?.meta;
  const { data: fields = [] } = useCustomerFields();
  const listFields = fields.filter((f) => f.showInList).slice(0, 3);
  const cols = 6 + listFields.length + (canBulk ? 1 : 0);
  const filtered = !!search || Object.values(filter).some(Boolean);
  const pageTicked = !!rows?.length && rows.every((c) => ticked.has(c.id));
  const tick = (ids: string[], on: boolean) =>
    setTicked((was) => {
      const next = new Set(was);
      for (const id of ids) if (on) next.add(id);
        else next.delete(id);
      return next;
    });

  return (
    <div className="space-y-5">
      <header className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight md:text-3xl">Customers</h1>
          <p className="text-sm text-muted-foreground">Search, view, suspend or reactivate accounts.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {canImport && (
            <Button asChild variant="outline">
              <Link to="/admin/customers/import">
                <Upload className="mr-1 h-4 w-4" /> Import
              </Link>
            </Button>
          )}
          {canEdit && (
            <Button onClick={() => setOpen(true)}>
              <Plus className="mr-1 h-4 w-4" /> Add customer
            </Button>
          )}
        </div>
      </header>

      <div className="flex flex-col gap-2 md:flex-row">
        <div className="relative flex-1">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search by name, account, phone, email, old ID or custom field…"
            className="h-11 pl-10"
          />
        </div>
      </div>
      <CustomerFilterFields value={filter} onChange={(v) => { setFilter(v); setPage(1); }} />

      {canBulk && (ticked.size > 0 || (filtered && !!meta?.total)) && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border bg-card p-3 text-sm" role="region" aria-label="Change many customers">
          {ticked.size > 0 ? (
            <>
              <span className="mr-auto">{ticked.size.toLocaleString()} ticked{ticked.size > BULK_MAX ? `. At most ${BULK_MAX} at once.` : ""}</span>
              <Button size="sm" variant="ghost" onClick={() => setTicked(new Set())}>Clear</Button>
              <Button size="sm" disabled={ticked.size > BULK_MAX} onClick={() => navigate("/admin/customers/changes/new", { state: { ids: [...ticked] } })}>Change them</Button>
            </>
          ) : (
            <>
              <span className="mr-auto">{meta!.total.toLocaleString()} found{meta!.total > BULK_MAX ? `. Narrow it to ${BULK_MAX} or fewer to change them together.` : ""}</span>
              <Button size="sm" variant="outline" disabled={meta!.total > BULK_MAX} onClick={() => navigate("/admin/customers/changes/new", { state: { filter: { ...filter, ...(search ? { search } : {}) } } })}>Change all of them</Button>
            </>
          )}
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
        <Table>
          <TableHeader>
            <TableRow className="bg-muted/40 hover:bg-muted/40">
              {canBulk && (
                <TableHead className="w-10">
                  <Checkbox checked={pageTicked} disabled={!rows?.length} onCheckedChange={(v) => tick((rows ?? []).map((c) => c.id), v === true)} aria-label="Tick everyone on this page" />
                </TableHead>
              )}
              <TableHead>Customer</TableHead>
              <TableHead className="hidden md:table-cell">Account</TableHead>
              <TableHead className="hidden lg:table-cell">Phone</TableHead>
              {listFields.map((f) => <TableHead key={f.key} className="hidden xl:table-cell">{f.label}</TableHead>)}
              <TableHead>Status</TableHead>
              <TableHead className="hidden md:table-cell">Joined</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: 8 }).map((_, i) => (
                <TableRow key={i}>
                  <TableCell colSpan={cols}><Skeleton className="h-9 w-full" /></TableCell>
                </TableRow>
              ))
            ) : error ? (
              <TableRow>
                <TableCell colSpan={cols} className="py-12 text-center text-sm text-destructive">{errorMessage(error)}</TableCell>
              </TableRow>
            ) : rows?.length === 0 ? (
              <TableRow>
                <TableCell colSpan={cols} className="p-0">
                  <EmptyState
                    title={filtered ? "No customers match these filters" : "No customers yet"}
                    description={
                      filtered
                        ? "Clear the search or the filters to see everyone."
                        : "Add a subscriber, import your list from a spreadsheet, or import from your MikroTik after NAS onboarding."
                    }
                    action={
                      canEdit && !filtered ? (
                        <div className="flex flex-wrap justify-center gap-2">
                          <Button onClick={() => setOpen(true)}>
                            <Plus className="mr-1 h-4 w-4" /> Add customer
                          </Button>
                          {canImport && (
                            <Button asChild variant="outline">
                              <Link to="/admin/customers/import"><Upload className="mr-1 h-4 w-4" /> Import from a spreadsheet</Link>
                            </Button>
                          )}
                        </div>
                      ) : undefined
                    }
                  />
                </TableCell>
              </TableRow>
            ) : (
              rows?.map((c) => (
                <TableRow key={c.id} className="hover:bg-muted/30">
                  {canBulk && (
                    <TableCell>
                      <Checkbox checked={ticked.has(c.id)} onCheckedChange={(v) => tick([c.id], v === true)} aria-label={`Tick ${c.fullName}`} />
                    </TableCell>
                  )}
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-primary/10 text-primary text-sm font-bold">
                        {c.fullName.charAt(0)}
                      </div>
                      <div className="min-w-0">
                        <p className="font-semibold leading-tight">{c.fullName}</p>
                        <p className="truncate text-xs text-muted-foreground">{c.email || c.planName || ""}</p>
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell">
                    <p className="font-mono text-xs">{c.accountNumber}</p>
                    {c.planName && <p className="text-[11px] text-muted-foreground">{c.planName}</p>}
                  </TableCell>
                  <TableCell className="hidden text-sm lg:table-cell num">{c.phone}</TableCell>
                  {listFields.map((f) => <TableCell key={f.key} className="hidden text-sm xl:table-cell">{formatCustomValue(f, c.customFields?.[f.key])}</TableCell>)}
                  <TableCell><StatusBadge status={c.status} /></TableCell>
                  <TableCell className="hidden text-sm text-muted-foreground md:table-cell">{formatDate(c.createdAt)}</TableCell>
                  <TableCell className="text-right">
                    <Button asChild variant="ghost" size="sm">
                      <Link to={`/admin/customers/${c.id}`}>
                        <Eye className="mr-1 h-3.5 w-3.5" /> View
                      </Link>
                    </Button>
                  </TableCell>
                </TableRow>
              ))
            )}
          </TableBody>
        </Table>
      </div>

      {meta && meta.total > 0 && (
        <div className="flex items-center justify-between text-xs text-muted-foreground">
          <span>
            {(meta.page - 1) * meta.limit + 1}–{Math.min(meta.page * meta.limit, meta.total)} of {meta.total}
          </span>
          <div className="flex gap-2">
            <Button variant="outline" size="sm" disabled={meta.page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
              <ChevronLeft className="h-4 w-4" /> Prev
            </Button>
            <Button variant="outline" size="sm" disabled={!meta.hasMore} onClick={() => setPage((p) => p + 1)}>
              Next <ChevronRight className="h-4 w-4" />
            </Button>
          </div>
        </div>
      )}

      <AddCustomerDialog open={open} onOpenChange={setOpen} />
    </div>
  );
}

function AddCustomerDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (o: boolean) => void }) {
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { can } = useAdminPermissions();
  const empty = { fullName: "", phone: "", email: "", address: "", area: "", notes: "", planId: NO_PLAN };
  const [form, setForm] = useState(empty);
  const [custom, setCustom] = useState<CustomDraft>({});
  const set = (k: keyof typeof empty) => (v: string) => setForm((f) => ({ ...f, [k]: v }));
  const { data: fields = [] } = useCustomerFields(open);
  const missingCustom = missingRequiredCustom(fields, custom);

  const { data: plans } = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans, enabled: open && can("plans.view") });

  const create = useMutation({
    mutationFn: () => {
      const input: CustomerInput = {
        fullName: form.fullName.trim(),
        phone: form.phone.trim(),
        email: form.email.trim() || null,
        address: form.address.trim() || null,
        area: form.area.trim() || null,
        notes: form.notes.trim() || null,
        ...(form.planId !== NO_PLAN ? { planId: form.planId } : {}),
      };
      const values = Object.fromEntries(Object.entries(valuesFrom(fields, custom)).filter(([, v]) => v !== null));
      if (Object.keys(values).length) input.customFields = values;
      return adminApi.createCustomer(input);
    },
    onSuccess: (c) => {
      toast({
        title: "Customer created",
        description: c.invoice ? `Account ${c.accountNumber} · invoice ${c.invoice.number} raised.` : `Account ${c.accountNumber}.`,
      });
      qc.invalidateQueries({ queryKey: ["admin", "customers"] });
      setForm(empty);
      setCustom({});
      onOpenChange(false);
      navigate(`/admin/customers/${c.id}`);
    },
    onError: (err) => toast({ title: "Couldn't create customer", description: errorMessage(err), variant: "destructive" }),
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader><DialogTitle>Add customer</DialogTitle></DialogHeader>
        <form
          className="grid gap-3"
          onSubmit={(e) => { e.preventDefault(); create.mutate(); }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="c-name">Full name</Label>
            <Input id="c-name" value={form.fullName} onChange={(e) => set("fullName")(e.target.value)} required minLength={2} />
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="c-phone">Phone</Label>
              <Input id="c-phone" value={form.phone} onChange={(e) => set("phone")(e.target.value)} placeholder="0712345678" required />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-email">Email (optional)</Label>
              <Input id="c-email" type="email" value={form.email} onChange={(e) => set("email")(e.target.value)} />
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <Label htmlFor="c-address">Address</Label>
              <Input id="c-address" value={form.address} onChange={(e) => set("address")(e.target.value)} />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="c-area">Area</Label>
              <Input id="c-area" value={form.area} onChange={(e) => set("area")(e.target.value)} />
            </div>
          </div>
          {can("plans.view") && (
            <div className="space-y-1.5">
              <Label>Plan (optional)</Label>
              <Select value={form.planId} onValueChange={set("planId")}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={NO_PLAN}>No plan yet</SelectItem>
                  {(plans ?? []).filter((p) => p.isActive).map((p) => (
                    <SelectItem key={p.id} value={p.id}>{p.name} · {p.speedMbps} Mbps</SelectItem>
                  ))}
                </SelectContent>
              </Select>
              <p className="text-[11px] text-muted-foreground">Picking a plan raises the first invoice; service starts once it's paid.</p>
            </div>
          )}
          <CustomFieldInputs fields={fields} draft={custom} onChange={setCustom} idPrefix="new" />
          <div className="space-y-1.5">
            <Label htmlFor="c-notes">Notes</Label>
            <Textarea id="c-notes" rows={2} value={form.notes} onChange={(e) => set("notes")(e.target.value)} />
          </div>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
            <Button type="submit" disabled={create.isPending || missingCustom.length > 0} title={missingCustom.length ? `Fill in ${missingCustom.map((f) => f.label).join(", ")}` : undefined}>
              {create.isPending ? "Creating…" : "Create customer"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
