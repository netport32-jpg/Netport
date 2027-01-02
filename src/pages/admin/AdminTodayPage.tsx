import { railLabel } from "@/lib/format";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Area, AreaChart, ResponsiveContainer, Tooltip } from "recharts";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Banknote,
  BellRing,
  CheckCircle2,
  Circle,
  ClipboardCheck,
  LifeBuoy,
  Loader2,
  MessageSquare,
  Router,
  ShieldAlert,
  Siren,
  ShoppingBag,
  UserPlus,
  Wifi,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Money } from "@/components/ui/money";
import { Progress } from "@/components/ui/progress";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { toast } from "sonner";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { TrendsSection } from "@/components/admin/today/TrendsSection";
import { connectionRequestsApi, requestSummaryKey } from "@/lib/connection-requests-api";
import { controlApi, type RemindWindow, type TodayData } from "@/lib/control-api";
import { smsCostText } from "@/lib/messages-api";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { cn } from "@/lib/utils";

/** Which cards a role home shows, in order (MASTER_PLAN §7.2). */
export type TodayFocus = "all" | "money" | "network";
const CARDS: Record<TodayFocus, CardId[]> = {
  all: ["money", "online", "sales", "network", "renewals", "support", "approvals", "balances", "security"],
  money: ["money", "sales", "balances", "renewals", "approvals"],
  network: ["network", "online", "support", "renewals"],
};
type CardId = "money" | "online" | "sales" | "network" | "renewals" | "support" | "approvals" | "balances" | "security";

const TITLES: Record<TodayFocus, string> = { all: "Overview", money: "Finance", network: "Network" };

/**
 * Overview (MASTER_PLAN §7.1). Until the ISP is live it is a setup checklist; afterwards the day's
 * numbers, each linking to the filtered list behind it. Cards the viewer may not see are absent.
 */
export default function AdminTodayPage({ focus = "all" }: { focus?: TodayFocus }) {
  const { session, can } = useAdminPermissions();
  const { data, isLoading, error, dataUpdatedAt } = useQuery({
    queryKey: ["dashboard", "today"],
    queryFn: controlApi.today,
    refetchInterval: 60_000,
    refetchOnWindowFocus: true,
  });
  const first = session?.user.fullName?.split(" ")[0];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">{focus === "all" ? `${greeting}${first ? `, ${first}` : ""}` : TITLES[focus]}</h1>
          <p className="text-sm text-muted-foreground">
            {new Intl.DateTimeFormat("en-KE", { weekday: "long", day: "numeric", month: "long", timeZone: data?.timezone }).format(new Date())}
            {" · "}
            {session?.tenant?.name}
          </p>
        </div>
        {dataUpdatedAt > 0 && <p className="text-xs text-muted-foreground">Updated {relativeTime(new Date(dataUpdatedAt).toISOString())} · refreshes every minute</p>}
      </header>

      {error && <div className="rounded-xl border border-danger/40 bg-danger-soft p-4 text-sm text-danger">{errorMessage(error)}</div>}

      {isLoading || !data ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-44 rounded-xl" />
          ))}
        </div>
      ) : (
        <>
          {data.mode === "setup" && focus === "all" && <SetupChecklist data={data} canInvite={can("staff.manage")} />}
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {focus === "all" && can("customers.view") && <NewRequestsCard />}
            {CARDS[focus].map((id) => (
              <TodayCardFor key={id} id={id} data={data} />
            ))}
          </div>
        </>
      )}

      {focus === "all" && can("analytics.view") && data?.mode === "operate" && <TrendsSection />}
    </div>
  );
}

// ----------------------------------------------------------------- setup mode

function SetupChecklist({ data, canInvite }: { data: TodayData; canInvite: boolean }) {
  const steps = [
    { done: !!data.setup.brandReady, title: "Add your name, logo and colour", hint: "So that customers see your company, not NetPort.", to: "/admin/settings?tab=brand" },
    { done: data.setup.paybillVerified, title: "Verify how you get paid", hint: "Connect your M-Pesa Paybill/Till or Paystack and confirm it.", to: "/admin/settings?tab=payments" },
    { done: data.setup.routerConnected, title: "Connect your first router", hint: "Paste one line into the MikroTik terminal; it connects itself.", to: "/admin/routers" },
    { done: data.setup.packageReady, title: "Create a package", hint: "Speed, price and how long it lasts.", to: "/admin/plans" },
    { done: !!data.setup.smsReady, title: "Get SMS ready", hint: "Top up a little, or connect your own SMS company.", to: "/admin/messages" },
    { done: !!data.setup.teamReady, title: "Invite a second person", hint: "So that someone can help customers when you are away.", to: "/admin/staff" },
    { done: data.setup.testPayment, title: "Make a test payment", hint: "Pay KES 1 to yourself to see money arrive end to end.", to: "/admin/payments" },
  ];
  const done = steps.filter((s) => s.done).length;
  return (
    <section className="rounded-xl border border-primary/30 bg-card p-5 shadow-xs" aria-labelledby="setup-title">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="setup-title" className="text-lg font-semibold">
            Get ready to go live
          </h2>
          <p className="text-sm text-muted-foreground">
            {done} of {steps.length} done. To go live you need the payment method, router, package and test payment.
          </p>
        </div>
        {canInvite && (
          <Button asChild variant="outline" size="sm">
            <Link to="/admin/staff">Invite a technician</Link>
          </Button>
        )}
      </div>
      <Progress value={(done / steps.length) * 100} className="mt-4 h-2" aria-label="Setup progress" />
      <ol className="mt-4 divide-y">
        {steps.map((s) => (
          <li key={s.title}>
            <Link to={s.to} className="flex items-start gap-3 py-3 hover:bg-muted/50">
              {s.done ? <CheckCircle2 className="mt-0.5 h-5 w-5 text-success" aria-label="Done" /> : <Circle className="mt-0.5 h-5 w-5 text-muted-foreground" aria-label="To do" />}
              <span>
                <span className={cn("block text-sm font-medium", s.done && "text-muted-foreground line-through")}>{s.title}</span>
                {!s.done && <span className="block text-xs text-muted-foreground">{s.hint}</span>}
              </span>
            </Link>
          </li>
        ))}
      </ol>
    </section>
  );
}

// ----------------------------------------------------------------- cards

function Card({ title, icon: Icon, to, children, className }: { title: string; icon: typeof Wifi; to?: string; children: React.ReactNode; className?: string }) {
  return (
    <section className={cn("flex flex-col rounded-xl border border-border bg-card p-5 shadow-xs", className)}>
      <header className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-2 text-sm font-semibold">
          <Icon className="h-4 w-4 text-muted-foreground" aria-hidden />
          {title}
        </h2>
        {to && (
          <Link to={to} className="text-xs font-medium text-primary hover:underline">
            Open
          </Link>
        )}
      </header>
      {children}
    </section>
  );
}

/** A number that is also a link to the list it counts. */
function Figure({ label, value, to, tone }: { label: string; value: React.ReactNode; to?: string; tone?: "warning" | "danger" | "success" }) {
  const body = (
    <>
      <span className={cn("block text-2xl font-semibold tracking-tight num", tone === "danger" && "text-danger", tone === "warning" && "text-warning", tone === "success" && "text-success")}>
        {value}
      </span>
      <span className="block text-xs text-muted-foreground">{label}</span>
    </>
  );
  return to ? (
    <Link to={to} className="-m-1.5 block rounded-md p-1.5 hover:bg-muted/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring">
      {body}
    </Link>
  ) : (
    <div>{body}</div>
  );
}

/** Side by side while every amount fits on its own line; a long one moves to a line of its own. */
function Figures({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap gap-x-6 gap-y-4 [&>*]:shrink-0 [&>*]:grow [&>*]:basis-20">{children}</div>;
}

function TodayCardFor({ id, data }: { id: CardId; data: TodayData }) {
  switch (id) {
    case "money":
      return data.money ? <MoneyCard money={data.money} /> : null;
    case "online":
      return data.online ? <OnlineCard online={data.online} /> : null;
    case "sales":
      return data.sales ? (
        <Card title="Sales today" icon={ShoppingBag}>
          <Figures>
            <Figure label="Hotspot sold" value={data.sales.hotspotSold} to="/admin/payments?status=success" />
            <Figure label="Vouchers used" value={data.sales.vouchersRedeemed} to="/admin/wifi-vouchers" />
            <Figure label="New customers" value={data.sales.newCustomers} to="/admin/customers" />
          </Figures>
        </Card>
      ) : null;
    case "network":
      return data.network ? (
        <Card title="Network" icon={Router} to="/admin/routers">
          <Figure
            label="Routers online"
            value={`${data.network.routersOnline} / ${data.network.routersTotal}`}
            to="/admin/routers"
            tone={data.network.routersOnline < data.network.routersTotal ? "warning" : undefined}
          />
          {data.network.openIncidents.length > 0 && (
            <ul className="mt-3 space-y-1.5 text-sm" aria-label="Open outages">
              {data.network.openIncidents.map((i) => (
                <li key={i.id}>
                  <Link to={`/admin/incidents/${i.id}`} className="flex items-center justify-between gap-2 rounded-md px-1 py-0.5 hover:bg-muted">
                    <span className="flex min-w-0 items-center gap-1.5">
                      <Siren className={cn("h-3.5 w-3.5 shrink-0", i.status === "suspected" ? "text-warning" : "text-danger")} aria-hidden />
                      <span className="truncate">
                        INC-{i.number}: {i.title}
                      </span>
                    </span>
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {i.customer_impact ? `${i.affected_count} affected` : "staff only"} · {relativeTime(i.started_at)}
                    </span>
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {data.network.offlineRouters.length > 0 ? (
            <ul className="mt-3 space-y-1.5 text-sm">
              {data.network.offlineRouters.map((r) => (
                <li key={r.id} className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5">
                    <AlertTriangle className="h-3.5 w-3.5 text-warning" aria-label="Offline" />
                    {r.name}
                  </span>
                  <span className="text-xs text-muted-foreground">{r.last_seen_at ? `seen ${relativeTime(r.last_seen_at)}` : "never connected"}</span>
                </li>
              ))}
            </ul>
          ) : (
            data.network.routersTotal > 0 && <p className="mt-3 text-sm text-success">All routers are reporting.</p>
          )}
        </Card>
      ) : null;
    case "renewals":
      return data.renewals ? <RenewalsCard renewals={data.renewals} /> : null;
    case "support":
      return data.support ? (
        <Card title="Support" icon={LifeBuoy} to="/admin/tickets">
          <Figures>
            <Figure label="Open" value={data.support.open} to="/admin/tickets?status=open" />
            <Figure label="Past SLA" value={data.support.slaBreached} to="/admin/tickets?status=open" tone={data.support.slaBreached ? "danger" : undefined} />
            <Figure label="Assigned to me" value={data.support.mine} to="/admin/tickets" />
          </Figures>
          {data.support.oldestWaitingSince && <p className="mt-3 text-xs text-muted-foreground">Oldest waiting since {relativeTime(data.support.oldestWaitingSince)}</p>}
        </Card>
      ) : null;
    case "approvals":
      return data.approvals && data.approvals.waiting > 0 ? (
        <Card title="Waiting for approval" icon={ClipboardCheck} to="/admin/approvals" className="border-warning/40">
          <Figure label="Time or credit above someone's limit" value={data.approvals.waiting} to="/admin/approvals" tone="warning" />
        </Card>
      ) : null;
    case "balances":
      return data.balances ? (
        <Card title="Balances" icon={MessageSquare} to="/admin/billing">
          <Figures>
            <Figure
              label={data.balances.sms?.low ? "Message balance · running low" : "Message balance"}
              value={data.balances.sms ? <Money amount={data.balances.sms.balanceKes} decimals /> : "—"}
              to="/admin/billing/sms"
              tone={data.balances.sms?.low ? "warning" : undefined}
            />
            <Figure
              label={data.balances.saasInvoice?.dueAt ? `NetPort bill due ${relativeTime(data.balances.saasInvoice.dueAt)}` : "NetPort bill"}
              value={data.balances.saasInvoice ? <Money amount={data.balances.saasInvoice.amount} /> : "Paid up"}
              to="/admin/billing"
            />
          </Figures>
        </Card>
      ) : null;
    case "security":
      return data.security && (data.security.staffWithoutMfa > 0 || data.security.credentialRevealsToday > 0) ? (
        <Card title="Security" icon={ShieldAlert} to="/admin/staff">
          <Figures>
            <Figure label="Staff yet to set up two-step" value={data.security.staffWithoutMfa} to="/admin/staff" tone={data.security.staffWithoutMfa ? "warning" : undefined} />
            <Figure label="Passwords revealed today" value={data.security.credentialRevealsToday} to="/admin/audit" />
          </Figures>
        </Card>
      ) : null;
  }
}

/** Asked for on its own: if it is slow or fails, the rest of the page doesn't notice. */
function NewRequestsCard() {
  const { data } = useQuery({ queryKey: requestSummaryKey, queryFn: connectionRequestsApi.summary, refetchInterval: 60_000, retry: false });
  if (!data) return null;
  return (
    <Card title="New requests" icon={UserPlus} to="/admin/requests" className={data.waitingTooLong ? "border-warning/40" : undefined}>
      <Figures>
        <Figure label="To call" value={data.new} to="/admin/requests?stage=new" />
        <Figure label="Waited too long" value={data.waitingTooLong} to="/admin/requests?stage=new" tone={data.waitingTooLong ? "warning" : undefined} />
      </Figures>
    </Card>
  );
}

function MoneyCard({ money }: { money: NonNullable<TodayData["money"]> }) {
  const base = money.sameTimeLastWeek;
  const change = base > 0 ? Math.round(((money.today - base) / base) * 100) : null;
  return (
    <Card title="Money in today" icon={Banknote} to="/admin/payments" className="md:col-span-2 xl:col-span-1 xl:row-span-2">
      <Figure label={`${money.payments} payment${money.payments === 1 ? "" : "s"}`} value={<Money amount={money.today} />} to="/admin/payments?status=success" />
      <p className="mt-1 flex items-center gap-1 text-xs text-muted-foreground">
        {change === null ? (
          "Nothing by this time last week"
        ) : (
          <>
            {change >= 0 ? <ArrowUpRight className="h-3.5 w-3.5 text-success" aria-hidden /> : <ArrowDownRight className="h-3.5 w-3.5 text-danger" aria-hidden />}
            <span className={change >= 0 ? "text-success" : "text-danger"}>{Math.abs(change)}%</span>
            {change >= 0 ? "more" : "less"} than this time last week (<Money amount={base} />)
          </>
        )}
      </p>
      {money.byRail.length > 0 && (
        <ul className="mt-4 space-y-1 text-sm" aria-label="By payment rail">
          {money.byRail.map((r) => (
            <li key={`${r.rail}-${r.provider}`} className="flex justify-between gap-2">
              <Link to={`/admin/payments?status=success&method=${encodeURIComponent(r.rail)}`} className="hover:underline">
                {railLabel(r.rail)}
              </Link>
              <span className="num text-muted-foreground">
                <Money amount={r.amount} /> · {r.count}
              </span>
            </li>
          ))}
        </ul>
      )}
      {money.suspense.count > 0 && (
        <Link to="/admin/payments?status=pending_approval" className="mt-3 flex items-center gap-1.5 rounded-md bg-warning-soft px-2 py-1.5 text-xs font-medium text-warning hover:underline">
          <AlertTriangle className="h-3.5 w-3.5" aria-hidden />
          {money.suspense.count} payment{money.suspense.count === 1 ? "" : "s"} need matching (<Money amount={money.suspense.amount} />)
        </Link>
      )}
      {money.recent.length > 0 && (
        <div className="mt-4 border-t pt-3">
          <p className="mb-2 text-xs font-medium text-muted-foreground">Latest</p>
          <ul className="space-y-1.5 text-sm">
            {money.recent.map((p) => (
              <li key={p.id} className="flex items-center justify-between gap-2">
                {p.customer_id ? (
                  <Link to={`/admin/customers/${p.customer_id}`} className="truncate hover:underline">
                    {p.customer ?? "Customer"}
                  </Link>
                ) : (
                  <span className="truncate text-muted-foreground">{p.receipt ?? "Unmatched"}</span>
                )}
                <span className="shrink-0 text-right">
                  <Money amount={p.amount} className="font-medium" />
                  <span className="block text-[11px] text-muted-foreground">{p.paid_at ? relativeTime(p.paid_at) : ""}</span>
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </Card>
  );
}

function OnlineCard({ online }: { online: NonNullable<TodayData["online"]> }) {
  const series = online.last24h.map((p) => ({ ...p, label: new Intl.DateTimeFormat("en-KE", { hour: "numeric" }).format(new Date(p.at)) }));
  return (
    <Card title="Online now" icon={Wifi} to="/admin/routers">
      <Figures>
        <Figure label="Hotspot" value={online.hotspot} />
        <Figure label={`PPPoE · of ${online.pppoeActive} active`} value={online.pppoe} to="/admin/customers?status=active" />
      </Figures>
      <div className="mt-3 h-14" role="img" aria-label={`Sessions over the last 24 hours, peak ${Math.max(0, ...online.last24h.map((p) => p.n))}`}>
        <ResponsiveContainer width="100%" height="100%">
          <AreaChart data={series} margin={{ top: 4, right: 0, bottom: 0, left: 0 }}>
            <defs>
              <linearGradient id="online-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" stopColor="hsl(var(--chart-1))" stopOpacity={0.25} />
                <stop offset="100%" stopColor="hsl(var(--chart-1))" stopOpacity={0} />
              </linearGradient>
            </defs>
            <Tooltip
              cursor={{ stroke: "hsl(var(--border))" }}
              contentStyle={{ background: "hsl(var(--popover))", border: "1px solid hsl(var(--border))", borderRadius: 8, fontSize: 12, padding: "4px 8px" }}
              labelFormatter={(_, p) => (p?.[0]?.payload as { label?: string } | undefined)?.label ?? ""}
              formatter={(v: number) => [v, "sessions"]}
            />
            <Area type="monotone" dataKey="n" stroke="hsl(var(--chart-1))" strokeWidth={2} fill="url(#online-fill)" isAnimationActive={false} />
          </AreaChart>
        </ResponsiveContainer>
      </div>
      <p className="mt-1 text-[11px] text-muted-foreground">Last 24 hours</p>
    </Card>
  );
}

function RenewalsCard({ renewals }: { renewals: NonNullable<TodayData["renewals"]> }) {
  const [window, setWindow] = useState<RemindWindow | null>(null);
  return (
    <Card title="Renewals due" icon={BellRing} to="/admin/customers?status=active">
      <Figures>
        <Figure label="Expire today" value={renewals.expiringToday} to="/admin/customers?status=active" tone={renewals.expiringToday ? "warning" : undefined} />
        <Figure label="Expire tomorrow" value={renewals.expiringTomorrow} to="/admin/customers?status=active" />
      </Figures>
      {renewals.canRemind && (renewals.expiringToday > 0 || renewals.expiringTomorrow > 0) && (
        <div className="mt-4 flex flex-wrap gap-2">
          {renewals.expiringToday > 0 && (
            <Button size="sm" variant="outline" onClick={() => setWindow("today")}>
              Remind today's
            </Button>
          )}
          {renewals.expiringTomorrow > 0 && (
            <Button size="sm" variant="outline" onClick={() => setWindow("tomorrow")}>
              Remind tomorrow's
            </Button>
          )}
        </div>
      )}
      {window && <RemindDialog window={window} onClose={() => setWindow(null)} />}
    </Card>
  );
}

/** Shows exactly who gets what and what it costs before anything is sent. */
function RemindDialog({ window, onClose }: { window: RemindWindow; onClose: () => void }) {
  const qc = useQueryClient();
  const est = useQuery({ queryKey: ["dashboard", "remind-estimate", window], queryFn: () => controlApi.remindEstimate(window), staleTime: 0 });
  const send = useMutation({
    mutationFn: () => controlApi.remindAll(window),
    onSuccess: (r) => {
      toast.success(r.sent ? `Reminder sent to ${r.sent} customer${r.sent === 1 ? "" : "s"}` : "Everyone had already been reminded today", {
        description: r.skipped ? `${r.skipped} skipped (already reminded or no phone).` : undefined,
      });
      void qc.invalidateQueries({ queryKey: ["dashboard", "today"] });
      onClose();
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const e = est.data;
  const short = e && e.kes !== null && e.kes > (e.balanceKes ?? 0);
  return (
    <AlertDialog open onOpenChange={(o) => !o && onClose()}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Remind customers expiring {window}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="space-y-3 text-sm">
              {est.isLoading && <Loader2 className="h-5 w-5 animate-spin" aria-label="Working out the cost" />}
              {est.error && <p className="text-danger">{errorMessage(est.error)}</p>}
              {e && e.recipients === 0 && <p>Nobody left to remind.</p>}
              {e && e.recipients > 0 && (
                <>
                  <p>
                    {smsCostText(e.recipients, e.segmentsEach, e.kes, e.balanceKes)}
                  </p>
                  {e.balanceWarning && <p className={`font-medium ${short ? "text-danger" : "text-warning"}`}>{e.balanceWarning}</p>}
                  {e.sample && (
                    <blockquote className="rounded-md border bg-muted/50 p-3 text-xs text-foreground">
                      <span className="mb-1 block text-[11px] uppercase tracking-wide text-muted-foreground">Example</span>
                      {e.sample}
                    </blockquote>
                  )}
                  <p className="text-xs">Customers already reminded today are skipped, so pressing this twice never double-sends.</p>
                </>
              )}
            </div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            disabled={!e || e.recipients === 0 || send.isPending}
            onClick={(ev) => {
              ev.preventDefault();
              send.mutate();
            }}
          >
            {send.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            Send {e?.recipients ? `${e.recipients} SMS` : ""}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
