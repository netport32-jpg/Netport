import { useMemo, useState } from "react";
import { useForm, Controller } from "react-hook-form";
import type { z } from "zod";
import { zodResolver } from "@hookform/resolvers/zod";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Plus, Power, PowerOff, Trash2, Ticket, Users, TrendingDown, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Badge } from "@/components/ui/badge";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { advancedApi } from "@/lib/advanced-api";
import { adminApi } from "@/lib/admin-api";
import { voucherSchema, type VoucherInput } from "@/lib/validators-advanced";
import { describeVoucher } from "@/lib/vouchers";
import { formatCurrency, formatDate } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { StatCard } from "@/components/admin/StatCard";
import type { Voucher } from "@/lib/advanced-types";
import { PermissionGate } from "@/hooks/use-permissions";

const isoDay = (d: Date) => d.toISOString().slice(0, 10);

export default function AdminVouchersPage() {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);

  const { data: vouchers } = useQuery({ queryKey: ["adv", "vouchers"], queryFn: () => advancedApi.listVouchers() });
  const { data: plans } = useQuery({ queryKey: ["admin", "plans"], queryFn: adminApi.listPlans });
  const { data: kpis } = useQuery({ queryKey: ["adv", "voucher-kpis"], queryFn: advancedApi.voucherKpis });
  const { data: redemptions } = useQuery({ queryKey: ["adv", "redemptions"], queryFn: () => advancedApi.listRedemptions() });

  const form = useForm<z.input<typeof voucherSchema>, unknown, VoucherInput>({
    resolver: zodResolver(voucherSchema),
    defaultValues: {
      code: "",
      type: "percent",
      value: 10,
      eligiblePlanIds: [],
      assignmentScope: "public",
      assignedUserIds: [],
      segment: "all",
      maxRedemptions: null,
      maxPerUser: 1,
      validFrom: isoDay(new Date()),
      validUntil: isoDay(new Date(Date.now() + 30 * 86400000)),
      isActive: true,
    },
  });

  const create = useMutation({
    mutationFn: (input: VoucherInput) =>
      advancedApi.createVoucher({
        code: input.code!,
        type: input.type!,
        value: input.value ?? 0,
        eligiblePlanIds: input.eligiblePlanIds ?? [],
        assignmentScope: input.assignmentScope!,
        assignedUserIds: input.assignedUserIds ?? [],
        segment: input.segment,
        maxRedemptions: input.maxRedemptions ?? null,
        maxPerUser: input.maxPerUser ?? 1,
        validFrom: new Date(input.validFrom!).toISOString(),
        validUntil: new Date(input.validUntil!).toISOString(),
        isActive: input.isActive ?? true,
      }),
    onSuccess: () => {
      toast({ title: "Voucher created" });
      qc.invalidateQueries({ queryKey: ["adv", "vouchers"] });
      qc.invalidateQueries({ queryKey: ["adv", "voucher-kpis"] });
      setOpen(false);
      form.reset();
    },
    onError: (err: { message?: string }) => toast({ title: err?.message ?? "Couldn't create", variant: "destructive" }),
  });

  const toggle = useMutation({
    mutationFn: (id: string) => advancedApi.toggleVoucher(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["adv", "vouchers"] }),
  });
  const del = useMutation({
    mutationFn: (id: string) => advancedApi.deleteVoucher(id),
    onSuccess: () => {
      toast({ title: "Voucher deleted" });
      qc.invalidateQueries({ queryKey: ["adv", "vouchers"] });
      qc.invalidateQueries({ queryKey: ["adv", "voucher-kpis"] });
    },
  });

  const type = form.watch("type");
  const scope = form.watch("assignmentScope");

  const redemptionCountByVoucher = useMemo(() => {
    const m = new Map<string, number>();
    (redemptions ?? []).filter((r) => r.status === "applied").forEach((r) => m.set(r.voucherId, (m.get(r.voucherId) ?? 0) + 1));
    return m;
  }, [redemptions]);

  return (
    <div className="space-y-6">
      <header className="flex items-center justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight">Vouchers</h1>
          <p className="text-sm text-muted-foreground">Create and track promotional discounts.</p>
        </div>
        <PermissionGate permission="vouchers.manage">
          <Button onClick={() => setOpen(true)} >
            <Plus className="mr-1 h-4 w-4" /> New voucher
          </Button>
        </PermissionGate>
      </header>

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <StatCard label="Total vouchers" value={String(kpis?.totalCreated ?? 0)} icon={Ticket} />
        <StatCard label="Active" value={String(kpis?.active ?? 0)} icon={CheckCircle2} accent="success" />
        <StatCard label="Redemptions" value={String(kpis?.redeemed ?? 0)} icon={Users} accent="info" />
        <StatCard
          label="Discount given"
          value={formatCurrency(kpis?.revenueImpact ?? 0)}
          icon={TrendingDown}
          accent="warning"
        />
      </div>

      <Tabs defaultValue="catalog">
        <TabsList>
          <TabsTrigger value="catalog">Catalog</TabsTrigger>
          <TabsTrigger value="redemptions">Redemptions</TabsTrigger>
        </TabsList>

        <TabsContent value="catalog" className="mt-4">
          <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Code</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead>Audience</TableHead>
                  <TableHead>Validity</TableHead>
                  <TableHead>Redeemed</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(vouchers ?? []).map((v) => (
                  <TableRow key={v.id}>
                    <TableCell className="font-mono text-xs font-bold">{v.code}</TableCell>
                    <TableCell>{describeVoucher(v)}</TableCell>
                    <TableCell className="text-xs">
                      {v.assignmentScope === "public" && "Public"}
                      {v.assignmentScope === "users" && `${(v.assignedUserIds ?? []).length} user(s)`}
                      {v.assignmentScope === "segment" && `Segment: ${v.segment}`}
                    </TableCell>
                    <TableCell className="text-xs num">
                      {formatDate(v.validFrom)} → {formatDate(v.validUntil)}
                    </TableCell>
                    <TableCell className="num text-xs">
                      {redemptionCountByVoucher.get(v.id) ?? 0}
                      {v.maxRedemptions ? ` / ${v.maxRedemptions}` : ""}
                    </TableCell>
                    <TableCell>
                      {v.isActive ? (
                        <Badge variant="secondary" className="bg-success/10 text-success">Active</Badge>
                      ) : (
                        <Badge variant="outline">Disabled</Badge>
                      )}
                    </TableCell>
                    <TableCell className="text-right">
                      <PermissionGate permission="vouchers.manage">
                        <Button variant="ghost" size="icon" onClick={() => toggle.mutate(v.id)} aria-label="Toggle">
                          {v.isActive ? <PowerOff className="h-4 w-4" /> : <Power className="h-4 w-4" />}
                        </Button>
                        <Button variant="ghost" size="icon" onClick={() => del.mutate(v.id)} aria-label="Delete">
                          <Trash2 className="h-4 w-4 text-destructive" />
                        </Button>
                      </PermissionGate>
                    </TableCell>
                  </TableRow>
                ))}
                {!vouchers?.length && (
                  <TableRow>
                    <TableCell colSpan={7} className="py-12 text-center text-sm text-muted-foreground">
                      No vouchers yet. Create your first promotion.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="redemptions" className="mt-4">
          <div className="overflow-hidden rounded-2xl border border-border/60 bg-card">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  <TableHead>Customer</TableHead>
                  <TableHead>Voucher</TableHead>
                  <TableHead>Discount</TableHead>
                  <TableHead>Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(redemptions ?? []).map((r) => {
                  const v = vouchers?.find((x) => x.id === r.voucherId);
                  return (
                    <TableRow key={r.id}>
                      <TableCell className="text-xs num">{formatDate(r.redeemedAt)}</TableCell>
                      <TableCell className="font-mono text-xs">{r.customerId}</TableCell>
                      <TableCell className="font-mono text-xs">{v?.code ?? r.voucherId}</TableCell>
                      <TableCell className="num">{formatCurrency(r.discountAmount)}</TableCell>
                      <TableCell>
                        <Badge variant="outline" className="capitalize">{r.status}</Badge>
                      </TableCell>
                    </TableRow>
                  );
                })}
                {!redemptions?.length && (
                  <TableRow>
                    <TableCell colSpan={5} className="py-12 text-center text-sm text-muted-foreground">
                      No redemptions yet. They appear here when customers use a voucher at checkout.
                    </TableCell>
                  </TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </TabsContent>
      </Tabs>

      {/* Create dialog */}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>New voucher</DialogTitle>
          </DialogHeader>
          <form onSubmit={form.handleSubmit((d) => create.mutate(d))} className="grid gap-4">
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="code">Code</Label>
                <Input id="code" placeholder="WELCOME50" className="uppercase" {...form.register("code")} />
                {form.formState.errors.code && <p className="text-xs text-destructive">{form.formState.errors.code.message}</p>}
              </div>
              <div className="space-y-1.5">
                <Label>Type</Label>
                <Controller
                  control={form.control}
                  name="type"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="full">Full — covers plan</SelectItem>
                        <SelectItem value="percent">Percent off</SelectItem>
                        <SelectItem value="fixed">Fixed KES off</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
            </div>

            {type !== "full" && (
              <div className="space-y-1.5">
                <Label htmlFor="value">{type === "percent" ? "Percent (1–100)" : "Amount (KES)"}</Label>
                <Input id="value" type="number" {...form.register("value")} />
                {form.formState.errors.value && <p className="text-xs text-destructive">{form.formState.errors.value.message}</p>}
              </div>
            )}

            <div className="space-y-1.5">
              <Label>Eligible plans</Label>
              <div className="flex flex-wrap gap-2">
                <Controller
                  control={form.control}
                  name="eligiblePlanIds"
                  render={({ field }) => (
                    <>
                      {(plans ?? []).map((p) => {
                        const checked = field.value.includes(p.id);
                        return (
                          <button
                            type="button"
                            key={p.id}
                            onClick={() =>
                              field.onChange(checked ? field.value.filter((x) => x !== p.id) : [...field.value, p.id])
                            }
                            className={`rounded-full border px-3 py-1 text-xs transition-colors ${checked ? "border-primary bg-primary text-primary-foreground" : "border-border bg-card hover:bg-muted"
                              }`}
                          >
                            {p.name}
                          </button>
                        );
                      })}
                    </>
                  )}
                />
                <p className="text-[11px] text-muted-foreground">Leave empty to apply to all plans.</p>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label>Audience</Label>
                <Controller
                  control={form.control}
                  name="assignmentScope"
                  render={({ field }) => (
                    <Select value={field.value} onValueChange={field.onChange}>
                      <SelectTrigger><SelectValue /></SelectTrigger>
                      <SelectContent>
                        <SelectItem value="public">Public — anyone with code</SelectItem>
                        <SelectItem value="segment">Segment</SelectItem>
                        <SelectItem value="users">Specific users</SelectItem>
                      </SelectContent>
                    </Select>
                  )}
                />
              </div>
              {scope === "segment" && (
                <div className="space-y-1.5">
                  <Label>Segment</Label>
                  <Controller
                    control={form.control}
                    name="segment"
                    render={({ field }) => (
                      <Select value={field.value} onValueChange={field.onChange}>
                        <SelectTrigger><SelectValue /></SelectTrigger>
                        <SelectContent>
                          <SelectItem value="all">All customers</SelectItem>
                          <SelectItem value="active">Active only</SelectItem>
                          <SelectItem value="expiring">Expiring soon</SelectItem>
                          <SelectItem value="suspended">Suspended</SelectItem>
                        </SelectContent>
                      </Select>
                    )}
                  />
                </div>
              )}
              {scope === "users" && (
                <div className="space-y-1.5">
                  <Label htmlFor="users">Customer IDs (comma-separated)</Label>
                  <Controller
                    control={form.control}
                    name="assignedUserIds"
                    render={({ field }) => (
                      <Input
                        id="users"
                        placeholder="cust_demo_001, cust_0003"
                        value={(field.value ?? []).join(", ")}
                        onChange={(e) =>
                          field.onChange(
                            e.target.value
                              .split(",")
                              .map((s) => s.trim())
                              .filter(Boolean),
                          )
                        }
                      />
                    )}
                  />
                  {form.formState.errors.assignedUserIds && (
                    <p className="text-xs text-destructive">{form.formState.errors.assignedUserIds.message as string}</p>
                  )}
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="from">Valid from</Label>
                <Input id="from" type="date" {...form.register("validFrom")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="until">Valid until</Label>
                <Input id="until" type="date" {...form.register("validUntil")} />
                {form.formState.errors.validUntil && <p className="text-xs text-destructive">{form.formState.errors.validUntil.message}</p>}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1.5">
                <Label htmlFor="max">Max total redemptions</Label>
                <Input id="max" type="number" placeholder="Unlimited" {...form.register("maxRedemptions")} />
              </div>
              <div className="space-y-1.5">
                <Label htmlFor="perUser">Max per user</Label>
                <Input id="perUser" type="number" {...form.register("maxPerUser")} />
              </div>
            </div>

            <div className="flex items-center justify-between rounded-lg bg-muted/50 px-3 py-2">
              <Label htmlFor="active" className="text-sm">Active immediately</Label>
              <Controller
                control={form.control}
                name="isActive"
                render={({ field }) => <Switch id="active" checked={field.value} onCheckedChange={field.onChange} />}
              />
            </div>

            <DialogFooter>
              <Button type="button" variant="outline" onClick={() => setOpen(false)}>Cancel</Button>
              <Button type="submit"  disabled={create.isPending}>
                {create.isPending ? "Creating…" : "Create voucher"}
              </Button>
            </DialogFooter>
          </form>
        </DialogContent>
      </Dialog>
    </div>
  );
}
