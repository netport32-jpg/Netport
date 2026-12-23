import { useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { toast } from "sonner";
import { AlertTriangle, Bot, Cable, Loader2, MapPin, MousePointerClick, Trash2, X } from "lucide-react";
import { Link } from "react-router-dom";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { errorMessage } from "@/lib/api";
import {
  formatMetres,
  infraApi,
  LOCATION_SOURCE_LABELS,
  MAP_NODE_LABELS,
  MAP_ROUTE_LABELS,
  type MapNode,
  type MapNodeKind,
  type MapRoute,
  type MapRouteKind,
  type MapRouteStatus,
  type MapCustomer,
  type NetworkMap,
  type OutageArea,
} from "@/lib/infra-api";

const TILE_URL = import.meta.env.VITE_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png";
const ATTRIBUTION = import.meta.env.VITE_MAP_ATTRIBUTION || '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors';
/** Nairobi, when the ISP has nothing on the map yet. */
const DEFAULT_VIEW: [number, number] = [-1.286, 36.817];

const NODE_LETTER: Record<MapNodeKind, string> = { olt: "O", cabinet: "C", splitter: "S", closure: "J", pole: "P", tower: "T", ap: "A", other: "•" };
const STATUS_LABEL: Record<MapRouteStatus, string> = { live: "Working", planned: "Planned", damaged: "Damaged / cut" };

/** Resolve a theme token to a colour Leaflet can paint (SVG attributes don't read CSS variables). */
const token = (name: string) => `hsl(${getComputedStyle(document.documentElement).getPropertyValue(name).trim()})`;

type Draft = { type: "node"; at: [number, number] } | { type: "route"; path: [number, number][] } | null;
type Selected = { type: "node"; item: MapNode } | { type: "route"; item: MapRoute } | { type: "customer"; item: MapCustomer } | null;
type Tool = "look" | "point" | "route";

/** Network → Network & fibre map: sites, OLTs, splitters, closures and fibre runs on one map. */
export default function AdminNetworkMapPage() {
  const { can } = useAdminPermissions();
  const canEdit = can("network.manage");
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({ queryKey: ["network-map"], queryFn: infraApi.map });
  const [tool, setTool] = useState<Tool>("look");
  const [draft, setDraft] = useState<Draft>(null);
  const [selected, setSelected] = useState<Selected>(null);
  const [layers, setLayers] = useState({ sites: true, nodes: true, routes: true, customers: true, areas: true });
  const [focus, setFocus] = useState<{ at: [number, number]; n: number } | null>(null);
  const areas = useQuery({ queryKey: ["network-outage-areas"], queryFn: infraApi.outageAreas, refetchInterval: 60_000 });

  const refresh = () => qc.invalidateQueries({ queryKey: ["network-map"] });

  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold tracking-tight">Network & fibre map</h1>
          <p className="text-sm text-muted-foreground">Your sites, OLTs, splitters, joint closures and fibre runs. Mark a cut so the team knows where to go.</p>
        </div>
        {data && (
          <dl className="flex flex-wrap gap-x-6 gap-y-1 text-sm">
            <div><dt className="text-muted-foreground">Fibre drawn</dt><dd className="font-semibold tabular-nums">{formatMetres(data.totals.fibreM)}</dd></div>
            <div><dt className="text-muted-foreground">Free splitter ports</dt><dd className="font-semibold tabular-nums">{data.totals.splitterPortsFree}</dd></div>
            <div><dt className="text-muted-foreground">Damaged runs</dt><dd className={data.totals.damaged ? "font-semibold text-danger" : "font-semibold"}>{data.totals.damaged}</dd></div>
          </dl>
        )}
      </header>

      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border bg-card p-3">
        {canEdit ? (
          <div role="group" aria-label="What a click on the map does" className="flex flex-wrap gap-1.5">
            <ToolButton active={tool === "look"} onClick={() => (setTool("look"), setDraft(null))} icon={MousePointerClick}>Look around</ToolButton>
            <ToolButton active={tool === "point"} onClick={() => (setTool("point"), setDraft(null), setSelected(null))} icon={MapPin}>Add a point</ToolButton>
            <ToolButton active={tool === "route"} onClick={() => (setTool("route"), setDraft({ type: "route", path: [] }), setSelected(null))} icon={Cable}>Draw a fibre run</ToolButton>
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">View only.</p>
        )}
        <fieldset className="flex flex-wrap gap-3 text-sm">
          <legend className="sr-only">Show on the map</legend>
          {(
            [
              ["sites", "Sites"],
              ["nodes", "Points"],
              ["routes", "Fibre runs"],
              ["customers", data ? `Customers (${data.customers.length})` : "Customers"],
              ["areas", "Problem areas"],
            ] as const
          ).map(([k, label]) => (
            <label key={k} className="flex items-center gap-1.5">
              <input type="checkbox" checked={layers[k]} onChange={(e) => setLayers((l) => ({ ...l, [k]: e.target.checked }))} />
              {label}
            </label>
          ))}
        </fieldset>
      </div>

      {tool === "point" && <Hint>Click the map where the OLT, splitter, closure, pole or mast is.</Hint>}
      {tool === "route" && draft?.type === "route" && (
        <Hint>
          Click along the cable's path, one click per bend. {draft.path.length} point{draft.path.length === 1 ? "" : "s"} so far.
          {draft.path.length >= 2 && <> Then fill in the details on the right.</>}
          {draft.path.length > 0 && (
            <button type="button" className="ml-2 underline" onClick={() => setDraft({ type: "route", path: draft.path.slice(0, -1) })}>Undo last point</button>
          )}
        </Hint>
      )}
      {error && <p className="rounded-lg border border-danger/40 bg-danger-soft p-3 text-sm text-danger">{errorMessage(error)}</p>}

      <div className="grid gap-4 lg:grid-cols-[1fr_340px]">
        {isLoading || !data ? (
          <Skeleton className="h-[560px] w-full rounded-xl" />
        ) : (
          <div className="relative">
          <MapCanvas
            data={data}
            layers={layers}
            areas={areas.data?.areas ?? []}
            focus={focus}
            draft={draft}
            onMapClick={(at) => {
              if (tool === "point") setDraft({ type: "node", at });
              if (tool === "route") setDraft((d) => ({ type: "route", path: [...(d?.type === "route" ? d.path : []), at] }));
            }}
            onSelect={(s) => tool === "look" && setSelected(s)}
          />
            {/* Help with the map: goes to NetPort (Ideas for NetPort), with the page filled in. */}
            <Link
              to="/admin/feedback-to-netport?area=Network%20%26%20routers&from=/admin/network-map"
              className="absolute bottom-4 left-4 z-[500] inline-flex h-11 items-center gap-2 rounded-full border border-border bg-card px-3 text-sm font-medium shadow-md hover:bg-muted"
              title="Ask NetPort about the map, or tell us what's missing"
            >
              <Bot className="h-5 w-5 text-primary" aria-hidden />
              <span className="hidden sm:inline">Ask NetPort</span>
            </Link>
          </div>
        )}
        <aside className="space-y-4">
          {draft?.type === "node" && <NodeForm at={draft.at} onDone={() => (setDraft(null), refresh())} onCancel={() => setDraft(null)} />}
          {draft?.type === "route" && draft.path.length >= 2 && (
            <RouteForm path={draft.path} onDone={() => (setDraft({ type: "route", path: [] }), refresh())} onCancel={() => (setDraft(null), setTool("look"))} />
          )}
          {selected?.type === "customer" && !draft && <CustomerPanel c={selected.item} onClose={() => setSelected(null)} />}
          {selected && selected.type !== "customer" && !draft && <Details selected={selected} canEdit={canEdit} onClose={() => setSelected(null)} onChanged={refresh} />}
          {!draft && !selected && (
            <ProblemAreas
              data={areas.data}
              loading={areas.isLoading}
              onFocus={(a) => {
                setLayers((l) => ({ ...l, customers: true, areas: true }));
                setFocus((f) => ({ at: [a.latitude, a.longitude], n: (f?.n ?? 0) + 1 }));
              }}
            />
          )}
          {!draft && !selected && <Legend />}
        </aside>
      </div>
    </div>
  );
}

function ToolButton({ active, onClick, icon: Icon, children }: { active: boolean; onClick: () => void; icon: typeof MapPin; children: string }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1.5 text-sm font-medium ${active ? "border-primary bg-primary text-primary-foreground" : "border-border hover:bg-muted"}`}
    >
      <Icon className="h-4 w-4" aria-hidden />
      {children}
    </button>
  );
}

function Hint({ children }: { children: React.ReactNode }) {
  return <p className="rounded-lg border border-signal bg-signal-soft px-3 py-2 text-sm" role="status">{children}</p>;
}

function MapCanvas({
  data,
  layers,
  areas,
  focus,
  draft,
  onMapClick,
  onSelect,
}: {
  data: NetworkMap;
  layers: { sites: boolean; nodes: boolean; routes: boolean; customers: boolean; areas: boolean };
  areas: OutageArea[];
  focus: { at: [number, number]; n: number } | null;
  draft: Draft;
  onMapClick: (at: [number, number]) => void;
  onSelect: (s: Selected) => void;
}) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const group = useRef<L.LayerGroup | null>(null);
  const draftLayer = useRef<L.LayerGroup | null>(null);
  const clickRef = useRef(onMapClick);
  const selectRef = useRef(onSelect);
  clickRef.current = onMapClick;
  selectRef.current = onSelect;
  const fitted = useRef(false);

  useEffect(() => {
    if (!el.current || map.current) return;
    const m = L.map(el.current, { zoomControl: true }).setView(DEFAULT_VIEW, 12);
    L.tileLayer(TILE_URL, { maxZoom: 19, attribution: ATTRIBUTION }).addTo(m);
    group.current = L.layerGroup().addTo(m);
    draftLayer.current = L.layerGroup().addTo(m);
    m.on("click", (e: L.LeafletMouseEvent) => clickRef.current([round(e.latlng.lat), round(e.latlng.lng)]));
    map.current = m;
    return () => {
      m.remove();
      map.current = null;
    };
  }, []);

  const colors = useMemo(
    () => ({ live: token("--chart-1"), planned: token("--muted-foreground"), damaged: token("--danger"), node: token("--foreground"), site: token("--primary"), customer: token("--muted-foreground"), online: token("--success"), surface: token("--card"), warn: token("--warning") }),
    [],
  );

  useEffect(() => {
    const g = group.current;
    const m = map.current;
    if (!g || !m) return;
    g.clearLayers();
    const bounds: L.LatLngExpression[] = [];
    if (layers.areas) {
      for (const a of areas) {
        if (a.likelihood === "normal") continue;
        const c = a.likelihood === "likely" ? colors.damaged : colors.warn;
        L.circle([a.latitude, a.longitude], { radius: a.kind === "node" ? 250 : 600, color: c, weight: 2, fillOpacity: 0.12 })
          .bindTooltip(`${escapeHtml(a.label)} · ${a.offline} of ${a.total} offline${a.tickets24h ? ` · ${a.tickets24h} report${a.tickets24h === 1 ? "" : "s"} today` : ""}`, { sticky: true })
          .addTo(g);
      }
    }
    const homes: L.LatLngExpression[] = [];
    if (layers.customers) {
      for (const c of data.customers) {
        const who = c.name ? `${escapeHtml(c.name)}${c.accountNumber ? ` (${escapeHtml(c.accountNumber)})` : ""}` : "Customer";
        const dot = L.circleMarker([c.latitude, c.longitude], {
          radius: c.id ? 6 : 4,
          color: c.status !== "active" ? colors.customer : c.online ? colors.online : colors.damaged,
          weight: c.id ? 2 : 1,
          fillOpacity: 0.7,
        })
          .bindTooltip(`${who} · ${c.status !== "active" ? c.status : c.online ? "online" : "offline"}${c.id ? " · click for details" : ""}`)
          .addTo(g);
        if (c.id) {
          dot.on("click", (e: L.LeafletMouseEvent) => {
            L.DomEvent.stopPropagation(e);
            selectRef.current({ type: "customer", item: c });
          });
        }
        homes.push([c.latitude, c.longitude]);
      }
    }
    if (layers.routes) {
      for (const r of data.routes) {
        const line = L.polyline(r.path, {
          color: colors[r.status],
          weight: r.kind === "backbone" ? 5 : r.kind === "drop" ? 2 : 3,
          dashArray: r.status === "planned" ? "6 6" : r.kind === "wireless" ? "2 6" : undefined,
        });
        line.bindTooltip(`${escapeHtml(r.name)} · ${formatMetres(r.lengthM)}${r.status === "damaged" ? " · DAMAGED" : ""}`, { sticky: true });
        line.on("click", (e) => (L.DomEvent.stopPropagation(e), selectRef.current({ type: "route", item: r })));
        line.addTo(g);
        bounds.push(...r.path);
      }
    }
    if (layers.nodes) {
      for (const n of data.nodes) {
        const full = n.ports !== null && n.portsUsed !== null && n.portsUsed >= n.ports;
        const icon = L.divIcon({
          className: "",
          html: `<span style="display:grid;place-items:center;width:24px;height:24px;border-radius:9999px;background:${colors.surface};border:2px solid ${full ? colors.damaged : colors.node};font:600 11px system-ui">${NODE_LETTER[n.kind]}</span>`,
          iconSize: [24, 24],
          iconAnchor: [12, 12],
        });
        L.marker([n.latitude, n.longitude], { icon, title: `${MAP_NODE_LABELS[n.kind]}: ${n.name}`, keyboard: true })
          .on("click", (e) => (L.DomEvent.stopPropagation(e), selectRef.current({ type: "node", item: n })))
          .addTo(g);
        bounds.push([n.latitude, n.longitude]);
      }
    }
    if (layers.sites) {
      for (const s of data.sites) {
        if (s.latitude === null || s.longitude === null) continue;
        const icon = L.divIcon({
          className: "",
          html: `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 8px;border-radius:6px;background:${s.down ? colors.damaged : colors.site};color:#fff;font:600 12px system-ui;white-space:nowrap;box-shadow:0 0 0 2px ${colors.surface}">${escapeHtml(s.name)}${s.down ? ` · ${s.down} down` : ""}</span>`,
          iconAnchor: [0, 10],
        });
        L.marker([s.latitude, s.longitude], { icon, title: `${s.name}: ${s.routers} routers${s.down ? `, ${s.down} offline` : ""}` }).addTo(g);
        bounds.push([s.latitude, s.longitude]);
      }
    }
    // Frame the network; an ISP that hasn't drawn it yet sees its customers instead.
    const frame = bounds.length ? bounds : homes;
    if (!fitted.current && frame.length) {
      m.fitBounds(L.latLngBounds(frame), { padding: [40, 40], maxZoom: 16 });
      fitted.current = true;
    }
  }, [data, layers, colors, areas]);

  useEffect(() => {
    if (focus && map.current) map.current.flyTo(focus.at, 16);
  }, [focus]);

  useEffect(() => {
    const d = draftLayer.current;
    if (!d) return;
    d.clearLayers();
    if (draft?.type === "node") L.circleMarker(draft.at, { radius: 8, color: colors.live, weight: 3 }).addTo(d);
    if (draft?.type === "route" && draft.path.length) {
      L.polyline(draft.path, { color: colors.live, weight: 3, dashArray: "4 4" }).addTo(d);
      for (const p of draft.path) L.circleMarker(p, { radius: 4, color: colors.live, weight: 2 }).addTo(d);
    }
  }, [draft, colors]);

  return <div ref={el} className="h-[560px] w-full overflow-hidden rounded-xl border border-border" role="application" aria-label="Network map" />;
}

function NodeForm({ at, onDone, onCancel }: { at: [number, number]; onDone: () => void; onCancel: () => void }) {
  const [kind, setKind] = useState<MapNodeKind>("splitter");
  const [name, setName] = useState("");
  const [ports, setPorts] = useState("");
  const [used, setUsed] = useState("");
  const save = useMutation({
    mutationFn: () =>
      infraApi.createNode({ kind, name: name.trim(), latitude: at[0], longitude: at[1], ports: ports ? Number(ports) : null, portsUsed: used ? Number(used) : null }),
    onSuccess: () => (toast.success("Point added"), onDone()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const hasPorts = kind === "splitter" || kind === "olt" || kind === "cabinet";
  return (
    <Panel title="New point" onClose={onCancel}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="What is it?" id="nk">
          <select id="nk" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={kind} onChange={(e) => setKind(e.target.value as MapNodeKind)}>
            {Object.entries(MAP_NODE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <Field label="Name or label" id="nn"><Input id="nn" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. SP-Ruaka-03" required maxLength={80} /></Field>
        {hasPorts && (
          <div className="grid grid-cols-2 gap-2">
            <Field label="Ports" id="np"><Input id="np" type="number" min={1} max={1024} value={ports} onChange={(e) => setPorts(e.target.value)} placeholder="8" /></Field>
            <Field label="In use" id="nu"><Input id="nu" type="number" min={0} max={1024} value={used} onChange={(e) => setUsed(e.target.value)} placeholder="0" /></Field>
          </div>
        )}
        <p className="text-xs text-muted-foreground">At {at[0]}, {at[1]}</p>
        <Button type="submit" disabled={save.isPending || !name.trim()} className="w-full">{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save point</Button>
      </form>
    </Panel>
  );
}

function RouteForm({ path, onDone, onCancel }: { path: [number, number][]; onDone: () => void; onCancel: () => void }) {
  const [name, setName] = useState("");
  const [kind, setKind] = useState<MapRouteKind>("distribution");
  const [status, setStatus] = useState<MapRouteStatus>("live");
  const [cores, setCores] = useState("");
  const save = useMutation({
    mutationFn: () => infraApi.createRoute({ name: name.trim(), kind, status, path, cores: cores ? Number(cores) : null }),
    onSuccess: (r) => (toast.success(`Saved: ${formatMetres(r.lengthM)}`), onDone()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  return (
    <Panel title="New fibre run" onClose={onCancel}>
      <form className="space-y-3" onSubmit={(e) => (e.preventDefault(), save.mutate())}>
        <Field label="Name" id="rn"><Input id="rn" value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Feeder Ruaka–Banana" required maxLength={80} /></Field>
        <Field label="Type" id="rk">
          <select id="rk" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={kind} onChange={(e) => setKind(e.target.value as MapRouteKind)}>
            {Object.entries(MAP_ROUTE_LABELS).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="State" id="rs">
            <select id="rs" className="h-10 w-full rounded-md border border-input bg-background px-3 text-sm" value={status} onChange={(e) => setStatus(e.target.value as MapRouteStatus)}>
              {Object.entries(STATUS_LABEL).map(([k, l]) => <option key={k} value={k}>{l}</option>)}
            </select>
          </Field>
          {kind !== "wireless" && <Field label="Cores" id="rc"><Input id="rc" type="number" min={1} max={864} value={cores} onChange={(e) => setCores(e.target.value)} placeholder="24" /></Field>}
        </div>
        <Button type="submit" disabled={save.isPending || !name.trim()} className="w-full">{save.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}Save run</Button>
      </form>
    </Panel>
  );
}

function Details({ selected, canEdit, onClose, onChanged }: { selected: NonNullable<Selected>; canEdit: boolean; onClose: () => void; onChanged: () => void }) {
  const del = useMutation({
    mutationFn: () => (selected.type === "node" ? infraApi.deleteNode(selected.item.id) : infraApi.deleteRoute(selected.item.id)),
    onSuccess: () => (toast.success("Removed"), onClose(), onChanged()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const setStatus = useMutation({
    mutationFn: (status: MapRouteStatus) => infraApi.updateRoute(selected.item.id, { status }),
    onSuccess: () => (toast.success("Updated"), onClose(), onChanged()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const n = selected.type === "node" ? selected.item : null;
  const r = selected.type === "route" ? selected.item : null;
  return (
    <Panel title={selected.item.name} onClose={onClose}>
      <dl className="divide-y divide-border text-sm">
        {n && <Row k="Type" v={MAP_NODE_LABELS[n.kind]} />}
        {n && n.ports !== null && <Row k="Ports used" v={`${n.portsUsed ?? 0} of ${n.ports}`} />}
        {n && <Row k="Location" v={`${n.latitude}, ${n.longitude}`} />}
        {r && <Row k="Type" v={MAP_ROUTE_LABELS[r.kind]} />}
        {r && <Row k="Length" v={formatMetres(r.lengthM)} />}
        {r && r.cores && <Row k="Cores" v={String(r.cores)} />}
        {r && <Row k="State" v={STATUS_LABEL[r.status]} />}
      </dl>
      {canEdit && (
        <div className="mt-4 flex flex-wrap gap-2">
          {r && r.status !== "damaged" && <Button variant="outline" size="sm" onClick={() => setStatus.mutate("damaged")}>Mark as cut</Button>}
          {r && r.status !== "live" && <Button variant="outline" size="sm" onClick={() => setStatus.mutate("live")}>Mark as working</Button>}
          {n && (
            <a className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm" href={`https://www.google.com/maps/dir/?api=1&destination=${n.latitude},${n.longitude}`} target="_blank" rel="noreferrer noopener">
              Directions
            </a>
          )}
          <Button variant="ghost" size="sm" onClick={() => window.confirm(`Remove ${selected.item.name}?`) && del.mutate()}>
            <Trash2 className="mr-1.5 h-4 w-4" aria-hidden />Remove
          </Button>
        </div>
      )}
    </Panel>
  );
}

function ProblemAreas({
  data,
  loading,
  onFocus,
}: {
  data: { areas: OutageArea[]; located: number; unlocated: number } | undefined;
  loading: boolean;
  onFocus: (a: OutageArea) => void;
}) {
  const flagged = (data?.areas ?? []).filter((a) => a.likelihood !== "normal");
  return (
    <section className="rounded-xl border border-border bg-card p-4 text-sm" aria-labelledby="problem-areas">
      <h2 id="problem-areas" className="flex items-center gap-2 font-semibold">
        <AlertTriangle className="h-4 w-4 text-warning" aria-hidden />
        Problem areas
      </h2>
      <p className="mt-1 text-xs text-muted-foreground">
        Active customers grouped by the splitter or point that serves them, otherwise by neighbourhood. Updated every minute.
      </p>
      {loading ? (
        <Skeleton className="mt-3 h-16 w-full" />
      ) : flagged.length === 0 ? (
        <p className="mt-3 text-muted-foreground">No area has several homes offline or more than one report today.</p>
      ) : (
        <ul className="mt-3 space-y-2">
          {flagged.slice(0, 12).map((a) => (
            <li key={a.key} className="rounded-lg border border-border p-2.5">
              <button type="button" onClick={() => onFocus(a)} className="w-full text-left">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-medium">{a.label}</span>
                  <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${a.likelihood === "likely" ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning"}`}>
                    {a.likelihood === "likely" ? "Likely outage" : "Watch"}
                  </span>
                </div>
                <p className="mt-0.5 text-xs text-muted-foreground tabular-nums">
                  {a.offline} of {a.total} offline · {a.tickets24h} report{a.tickets24h === 1 ? "" : "s"} in 24 h
                </p>
              </button>
              {a.offlineCustomers.some((c) => c.name) && (
                <p className="mt-1 text-xs">
                  {a.offlineCustomers.filter((c) => c.name).slice(0, 4).map((c, i) => (
                    <span key={c.id}>
                      {i > 0 && ", "}
                      <Link to={`/admin/customers/${c.id}`} className="underline">{c.name}</Link>
                    </span>
                  ))}
                  {a.offline > 4 && <> and {a.offline - 4} more</>}
                </p>
              )}
            </li>
          ))}
        </ul>
      )}
      {data && data.unlocated > 0 && (
        <p className="mt-3 text-xs text-muted-foreground">
          {data.unlocated} active customer{data.unlocated === 1 ? " has" : "s have"} no location yet. Locations come from the technician's check-in on an install,
          the customer sharing it in their app, or a pin on the customer's page.
        </p>
      )}
    </section>
  );
}

function CustomerPanel({ c, onClose }: { c: MapCustomer; onClose: () => void }) {
  const state = c.status !== "active" ? c.status : c.online ? "Online" : "Offline";
  return (
    <Panel title={c.name ?? "Customer"} onClose={onClose}>
      <dl className="divide-y divide-border text-sm">
        {c.accountNumber && <Row k="Account" v={c.accountNumber} />}
        <Row k="Now" v={state} />
        {c.source && <Row k="Placed by" v={LOCATION_SOURCE_LABELS[c.source as keyof typeof LOCATION_SOURCE_LABELS] ?? c.source} />}
      </dl>
      <div className="mt-4 flex flex-wrap gap-2">
        {c.id && (
          <Link className="inline-flex h-9 items-center rounded-md bg-primary px-3 text-sm text-primary-foreground" to={`/admin/customers/${c.id}`}>
            Open customer
          </Link>
        )}
        <a className="inline-flex h-9 items-center rounded-md border border-border px-3 text-sm" href={`https://www.google.com/maps/dir/?api=1&destination=${c.latitude},${c.longitude}`} target="_blank" rel="noreferrer noopener">
          Directions
        </a>
      </div>
    </Panel>
  );
}

function Legend() {
  return (
    <section className="rounded-xl border border-border bg-card p-4 text-sm">
      <h2 className="font-semibold">Key</h2>
      <ul className="mt-3 space-y-2">
        <li className="flex items-center gap-2"><span className="h-1 w-8 rounded bg-[hsl(var(--chart-1))]" aria-hidden />Working fibre (thicker = backbone)</li>
        <li className="flex items-center gap-2"><span className="h-0 w-8 border-t-2 border-dashed border-muted-foreground" aria-hidden />Planned</li>
        <li className="flex items-center gap-2"><span className="h-1 w-8 rounded bg-danger" aria-hidden />Damaged / cut</li>
        <li className="flex items-center gap-2"><span className="grid h-5 w-5 place-items-center rounded-full border-2 border-foreground text-[10px] font-semibold" aria-hidden>S</span>Point: O OLT, C cabinet, S splitter, J closure, P pole, T mast, A access point</li>
        <li className="flex items-center gap-2"><span className="rounded bg-primary px-1.5 text-xs font-semibold text-primary-foreground" aria-hidden>Site</span>Site (red when a router is down)</li>
      </ul>
      <p className="mt-3 text-xs text-muted-foreground">Sites appear once they have a location (Network → Routers & sites). Customers: green online, red offline, grey not active. Click a customer for their page and directions; homes show once a technician checks in there or the customer shares their location from the app.</p>
    </section>
  );
}

function Panel({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-border bg-card p-4">
      <div className="mb-3 flex items-start justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        <button type="button" onClick={onClose} aria-label="Close" className="rounded p-1 hover:bg-muted"><X className="h-4 w-4" /></button>
      </div>
      {children}
    </section>
  );
}

function Field({ label, id, children }: { label: string; id: string; children: React.ReactNode }) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id}>{label}</Label>
      {children}
    </div>
  );
}

function Row({ k, v }: { k: string; v: string }) {
  return (
    <div className="flex justify-between gap-3 py-2">
      <dt className="text-muted-foreground">{k}</dt>
      <dd className="text-right font-medium">{v}</dd>
    </div>
  );
}

const round = (n: number) => Math.round(n * 1e6) / 1e6;
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
