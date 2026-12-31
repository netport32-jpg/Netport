import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, MoreHorizontal, PlugZap, RefreshCw, Server, Trash2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { routerApi } from "@/lib/router-api";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import type { NasDevice, NasRole, RouterIdentity, Site } from "@/lib/router-types";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { RemoveRouterDialog } from "./RemoveRouterDialog";
import { BlockRouterDialog, NewKeysDialog, RouterIdentityLine, useRouterIdentity } from "./RouterIdentity";

const ROLE_LABEL: Record<NasRole, string> = { pppoe: "PPPoE", hotspot: "Hotspot", both: "PPPoE + hotspot", core: "Core" };

/** Routers still waiting for the setup command to run (or to finish). */
const needsSetup = (n: NasDevice) => n.onboarding === "pending" || n.onboarding === "registered";

interface Props {
  routers: NasDevice[];
  loading: boolean;
  canManage: boolean;
  canSetup: boolean;
  onSetup: () => void;
  onResume: (nas: NasDevice) => void;
  onTest: (id: string) => void;
  testing: boolean;
}

export function SitesRoutersPanel({ routers, loading, canManage, canSetup, onSetup, onResume, onTest, testing }: Props) {
  const qc = useQueryClient();
  const sites = useQuery({ queryKey: ["admin", "sites"], queryFn: routerApi.listSites });
  const [removing, setRemoving] = useState<NasDevice | null>(null);
  const [rekeying, setRekeying] = useState<NasDevice | null>(null);
  const [blocking, setBlocking] = useState<NasDevice | null>(null);
  const identity = useRouterIdentity(routers.length > 0);
  const [siteToRemove, setSiteToRemove] = useState<Site | null>(null);

  const removeSite = useMutation({
    mutationFn: (id: string) => routerApi.deleteSite(id),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["admin", "sites"] }),
    onError: (e) => toast({ title: "Couldn't remove site", description: errorMessage(e), variant: "destructive" }),
  });

  // Sites in name order, then routers with no site; empty sites still show so they can be removed.
  const groups = useMemo(() => {
    const bySite = new Map<string | null, NasDevice[]>();
    for (const r of routers) bySite.set(r.siteId, [...(bySite.get(r.siteId) ?? []), r]);
    const list: { site: Site | null; routers: NasDevice[] }[] = (sites.data ?? [])
      .slice()
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((site) => ({ site, routers: bySite.get(site.id) ?? [] }));
    const unsited = bySite.get(null) ?? [];
    if (unsited.length) list.push({ site: null, routers: unsited });
    return list;
  }, [routers, sites.data]);

  if (loading || sites.isLoading) {
    return (
      <div className="space-y-2">
        {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-14 rounded-lg" />)}
      </div>
    );
  }

  if (!routers.length && !(sites.data ?? []).length) {
    return (
      <EmptyState
        icon={Server}
        title="Connect your first router"
        description="Paste one line into a MikroTik and NetPort sets up PPPoE or hotspot, the secure tunnel and RADIUS. Subscribers can pay and get online the same day."
        action={canSetup ? <Button onClick={onSetup}><PlugZap className="mr-1.5 h-4 w-4" /> Set up a router</Button> : undefined}
      />
    );
  }

  return (
    <div className="space-y-4">
      {groups.map(({ site, routers: list }) => (
        <section key={site?.id ?? "none"} className="overflow-hidden rounded-xl border border-border bg-card shadow-xs">
          <header className="flex items-center justify-between gap-3 border-b border-border bg-surface-sunken px-4 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <MapPin className="h-4 w-4 shrink-0 text-muted-foreground" />
              <h3 className="truncate text-sm font-medium">{site?.name ?? "No site"}</h3>
              {site?.county && <span className="text-xs text-muted-foreground">· {site.county}</span>}
              <span className="text-xs text-muted-foreground">· {list.length} {list.length === 1 ? "router" : "routers"}</span>
            </div>
            {site && canManage && list.length === 0 && (
              <Button size="sm" variant="ghost" className="h-7 text-muted-foreground" disabled={removeSite.isPending} onClick={() => setSiteToRemove(site)}>
                <Trash2 className="mr-1 h-3.5 w-3.5" /> Remove site
              </Button>
            )}
          </header>
          {list.length === 0 ? (
            <p className="px-4 py-3 text-sm text-muted-foreground">No routers here yet.</p>
          ) : (
            <ul className="divide-y divide-border">
              {list.map((n) => (
                <RouterRow key={n.id} nas={n} canManage={canManage} canSetup={canSetup} onResume={onResume} onTest={onTest} testing={testing} onRemove={setRemoving} identity={identity.get(n.id)} onNewKeys={setRekeying} onBlock={setBlocking} />
              ))}
            </ul>
          )}
        </section>
      ))}
      <RemoveRouterDialog nas={removing} routers={routers} onClose={() => setRemoving(null)} />
      <NewKeysDialog nas={rekeying} changing={!!rekeying && !!identity.get(rekeying.id)?.change} onClose={() => setRekeying(null)} />
      <BlockRouterDialog nas={blocking} onClose={() => setBlocking(null)} />
      <AlertDialog open={!!siteToRemove} onOpenChange={(o) => !o && setSiteToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove the site {siteToRemove?.name}?</AlertDialogTitle>
            <AlertDialogDescription>It has no routers. Its place on the network map goes too.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                if (siteToRemove) removeSite.mutate(siteToRemove.id);
                setSiteToRemove(null);
              }}
            >
              Remove site
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function RouterRow({
  nas, canManage, canSetup, onResume, onTest, testing, onRemove, identity, onNewKeys, onBlock,
}: {
  nas: NasDevice;
  canManage: boolean;
  canSetup: boolean;
  onResume: (n: NasDevice) => void;
  onTest: (id: string) => void;
  testing: boolean;
  onRemove: (n: NasDevice) => void;
  identity?: RouterIdentity;
  onNewKeys: (n: NasDevice) => void;
  onBlock: (n: NasDevice) => void;
}) {
  const setup = needsSetup(nas);
  const seen = nas.lastHeartbeatAt ?? nas.lastSeenAt;
  return (
    <li className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{nas.name}</span>
          {setup ? <StatusBadge status="pending" label="Setting up" /> : <StatusBadge status={nas.status === "unknown" ? "offline" : nas.status} />}
          <span className="rounded-md bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{ROLE_LABEL[nas.role]}</span>
          {nas.mode === "radius" && <span className="rounded-md bg-primary-soft px-1.5 py-0.5 text-[11px] text-primary">RADIUS</span>}
        </div>
        <p className="mt-0.5 truncate text-xs text-muted-foreground">
          {[nas.boardName, nas.routerOsVersion && `RouterOS ${nas.routerOsVersion}`, nas.tunnelIp ?? `${nas.host}:${nas.port}`]
            .filter(Boolean)
            .join(" · ")}
          {seen && ` · seen ${relativeTime(seen)}`}
        </p>
        {nas.lastError && <p className="mt-0.5 text-xs text-danger">{nas.lastError}</p>}
        <RouterIdentityLine identity={identity} />
        {nas.mode === "radius" && !setup && (
          <p className="mt-0.5 text-xs text-muted-foreground">
            {nas.survival
              ? `If NetPort can't be reached: ${nas.survival.customers.toLocaleString("en-KE")} customers stay online (list saved ${relativeTime(nas.survival.at)})`
              : "If NetPort can't be reached, new logins wait. Re-run the setup command to fix this."}
          </p>
        )}
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {setup && canSetup && (
          <Button size="sm" onClick={() => onResume(nas)}>
            <PlugZap className="mr-1 h-3.5 w-3.5" /> Continue setup
          </Button>
        )}
        {canManage && nas.onboarding === "manual" && (
          <Button size="sm" variant="ghost" disabled={testing} onClick={() => onTest(nas.id)}>
            <RefreshCw className="mr-1 h-3.5 w-3.5" /> Test
          </Button>
        )}
        {canSetup && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button size="icon" variant="ghost" className="h-8 w-8" aria-label={`More actions for ${nas.name}`}>
                <MoreHorizontal className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              {!setup && nas.onboarding !== "manual" && <DropdownMenuItem onClick={() => onResume(nas)}>Re-run setup command</DropdownMenuItem>}
              {!setup && identity && identity.state !== "no_key" && !identity.blocked && (
                <>
                  <DropdownMenuItem onClick={() => onNewKeys(nas)}>New keys…</DropdownMenuItem>
                  <DropdownMenuItem className="text-danger focus:text-danger" onClick={() => onBlock(nas)}>Block this router…</DropdownMenuItem>
                </>
              )}
              <DropdownMenuItem className="text-danger focus:text-danger" onClick={() => onRemove(nas)}>
                <Trash2 className="mr-2 h-4 w-4" aria-hidden /> Remove router…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </div>
    </li>
  );
}
