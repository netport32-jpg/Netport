import { useQuery } from "@tanstack/react-query";
import { useLocation } from "react-router-dom";
import { AlertTriangle, CheckCircle2, Clock, MessageCircle, Phone, Wrench } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { errorMessage, isApiError } from "@/lib/api";
import { formatDate, relativeTime } from "@/lib/format";
import { isTenantSurface } from "@/lib/tenant-host";
import { STATUS_COMPONENTS, statusApi, type IspStatusIncident, type IspStatusPage, type PlatformStatus, type StatusPost } from "@/lib/s10-api";
import { cn } from "@/lib/utils";

const at = (iso: string) => formatDate(iso, { dateStyle: "medium", timeStyle: "short" });
const length = (min: number) => (min < 60 ? `${min} min` : min < 1440 ? `${Math.floor(min / 60)} h ${min % 60} min` : `${Math.round(min / 1440)} days`);

/** `/status` on an ISP's own address shows that ISP; on NetPort's address, and at `/status/netport`, NetPort itself. */
export default function StatusPage() {
  const { pathname } = useLocation();
  return isTenantSurface() && pathname !== "/status/netport" ? <IspStatus /> : <NetportStatus />;
}

function Shell({ title, logoUrl, children, checkedAt }: { title: string; logoUrl?: string | null; children: React.ReactNode; checkedAt?: string }) {
  return (
    <main className="min-h-screen bg-background px-4 py-10">
      <div className="mx-auto max-w-2xl space-y-8">
        <header className="flex items-center gap-3">
          {logoUrl && <img src={logoUrl} alt="" className="h-10 w-10 rounded-lg object-contain" />}
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
        </header>
        {children}
        {checkedAt && <p className="text-xs text-muted-foreground">Checked {at(checkedAt)}. This page refreshes by itself.</p>}
      </div>
    </main>
  );
}

function Headline({ tone, children }: { tone: "ok" | "planned" | "problem"; children: React.ReactNode }) {
  const Icon = tone === "ok" ? CheckCircle2 : tone === "planned" ? Wrench : AlertTriangle;
  return (
    <p
      role="status"
      className={cn(
        "flex items-center gap-3 rounded-xl border px-5 py-4 text-lg font-semibold",
        tone === "ok" ? "border-success/30 bg-success-soft text-success" : tone === "planned" ? "border-primary/30 bg-primary-soft text-primary" : "border-danger/30 bg-danger-soft text-danger",
      )}
    >
      <Icon className="h-6 w-6 shrink-0" /> {children}
    </p>
  );
}

const Loading = () => (
  <Shell title="Status">
    <Skeleton className="h-16 rounded-xl" />
    <Skeleton className="h-40 rounded-xl" />
  </Shell>
);

function Failed({ error, retry }: { error: unknown; retry: () => void }) {
  const off = isApiError(error) && error.status === 404;
  return (
    <Shell title="Status">
      <p className="text-sm text-muted-foreground">{off ? "This provider doesn't have a public status page." : errorMessage(error)}</p>
      {!off && <Button onClick={retry}>Retry</Button>}
    </Shell>
  );
}

// ---------------------------------------------------------------- ISP

function IspStatus() {
  const q = useQuery({ queryKey: ["public-status"], queryFn: statusApi.isp, refetchInterval: 60_000, retry: 1 });
  if (q.isLoading) return <Loading />;
  if (!q.data) return <Failed error={q.error} retry={() => void q.refetch()} />;
  return <IspStatusView s={q.data} />;
}

export function IspStatusView({ s }: { s: IspStatusPage }) {
  const wa = s.isp.whatsappNumber?.replace(/\D/g, "");
  return (
    <Shell title={`${s.isp.name} status`} logoUrl={s.isp.logoUrl} checkedAt={s.checkedAt}>
      <Headline tone={s.state === "ok" ? "ok" : "problem"}>
        {s.state === "ok" ? "No known problems" : s.open.length === 1 ? "There is a problem we're working on" : `We're working on ${s.open.length} problems`}
      </Headline>

      {s.open.length > 0 && (
        <ul className="space-y-3">
          {s.open.map((i) => (
            <li key={i.id} className="rounded-xl border border-border bg-card p-4">
              <p className="font-medium">{i.place ?? "All areas"}</p>
              <p className="mt-1 text-sm">{i.message}</p>
              <p className="mt-2 text-xs text-muted-foreground">
                Started {relativeTime(i.startedAt)}
                {i.eta && new Date(i.eta) > new Date() ? ` · expected back by ${at(i.eta)}` : ""}
              </p>
            </li>
          ))}
        </ul>
      )}

      {s.sites.length > 0 && (
        <section>
          <h2 className="mb-2 text-sm font-semibold">Areas</h2>
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {s.sites.map((p) => (
              <StateRow key={p.name} name={p.name} ok={p.state === "ok"} label={p.state === "ok" ? "Working" : "Problem"} />
            ))}
          </ul>
        </section>
      )}

      <section>
        <h2 className="mb-2 text-sm font-semibold">Last {s.historyDays} days</h2>
        {s.history.length === 0 ? (
          <p className="text-sm text-muted-foreground">No earlier problems.</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-card">
            {s.history.map((i: IspStatusIncident) => (
              <li key={i.id} className="flex flex-wrap justify-between gap-x-4 px-4 py-2.5 text-sm">
                <span>{i.place ?? "All areas"}</span>
                <span className="text-muted-foreground">
                  {at(i.startedAt)} · lasted {length(i.minutes)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {(s.isp.supportPhone || wa) && (
        <section className="space-y-2">
          <p className="text-sm text-muted-foreground">Is your internet down but nothing is listed here? Tell us.</p>
          <div className="flex flex-wrap gap-2">
            {s.isp.supportPhone && (
              <Button variant="outline" asChild>
                <a href={`tel:${s.isp.supportPhone}`}>
                  <Phone className="mr-2 h-4 w-4" /> {s.isp.supportPhone}
                </a>
              </Button>
            )}
            {wa && (
              <Button variant="outline" asChild>
                <a href={`https://wa.me/${wa}`} target="_blank" rel="noreferrer">
                  <MessageCircle className="mr-2 h-4 w-4" /> WhatsApp
                </a>
              </Button>
            )}
          </div>
        </section>
      )}
    </Shell>
  );
}

function StateRow({ name, ok, label }: { name: string; ok: boolean; label: string }) {
  return (
    <li className="flex items-center justify-between gap-4 px-4 py-2.5 text-sm">
      <span>{name}</span>
      <span className={cn("flex items-center gap-1.5 font-medium", ok ? "text-success" : "text-danger")}>
        {ok ? <CheckCircle2 className="h-4 w-4" /> : <AlertTriangle className="h-4 w-4" />} {label}
      </span>
    </li>
  );
}

// ---------------------------------------------------------------- NetPort

const STATE_LABEL: Record<PlatformStatus["state"], string> = { ok: "Working", maintenance: "Maintenance", minor: "Some problems", major: "Not working" };
const HEADLINE: Record<PlatformStatus["state"], string> = {
  ok: "Everything is working",
  maintenance: "Planned maintenance is under way",
  minor: "Some things aren't working well",
  major: "There is a serious problem",
};

function NetportStatus() {
  const q = useQuery({ queryKey: ["public-status", "netport"], queryFn: statusApi.platform, refetchInterval: 60_000, retry: 1 });
  if (q.isLoading) return <Loading />;
  if (!q.data) return <Failed error={q.error} retry={() => void q.refetch()} />;
  const s = q.data;
  return (
    <Shell title="NetPort status" checkedAt={s.checkedAt}>
      <Headline tone={s.state === "ok" ? "ok" : s.state === "maintenance" ? "planned" : "problem"}>{HEADLINE[s.state]}</Headline>
      {s.open.map((p) => (
        <Post key={p.id} p={p} />
      ))}
      <ul className="divide-y divide-border rounded-xl border border-border bg-card">
        {s.components.map((c) => (
          <StateRow key={c.key} name={STATUS_COMPONENTS[c.key]} ok={c.state === "ok"} label={STATE_LABEL[c.state]} />
        ))}
      </ul>
      {s.planned.length > 0 && (
        <section className="space-y-3">
          <h2 className="text-sm font-semibold">Planned</h2>
          {s.planned.map((p) => (
            <Post key={p.id} p={p} />
          ))}
        </section>
      )}
      <section className="space-y-3">
        <h2 className="text-sm font-semibold">Last {s.historyDays} days</h2>
        {s.history.length === 0 ? <p className="text-sm text-muted-foreground">No earlier problems.</p> : s.history.map((p) => <Post key={p.id} p={p} />)}
      </section>
    </Shell>
  );
}

function Post({ p }: { p: StatusPost }) {
  return (
    <article className="rounded-xl border border-border bg-card p-4">
      <h3 className="font-medium">{p.title}</h3>
      <p className="mt-1 whitespace-pre-line text-sm">{p.body}</p>
      {p.resolution && <p className="mt-2 whitespace-pre-line text-sm text-success">Fixed: {p.resolution}</p>}
      <p className="mt-2 flex items-center gap-1.5 text-xs text-muted-foreground">
        <Clock className="h-3.5 w-3.5" />
        {at(p.startsAt)}
        {p.resolvedAt ? ` to ${at(p.resolvedAt)}` : ""} · {p.components.map((c) => STATUS_COMPONENTS[c]).join(", ")}
      </p>
    </article>
  );
}
