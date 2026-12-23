import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Crosshair, Loader2, MapPin } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { errorMessage } from "@/lib/api";
import { formatDate } from "@/lib/format";
import { infraApi, LOCATION_SOURCE_LABELS, MAP_NODE_LABELS, type CustomerLocation } from "@/lib/infra-api";
import { currentPosition } from "@/lib/geolocation";

/**
 * Where the home is and which splitter / point serves it. Used by the fibre map and to group
 * outage reports by area. The point usually comes from the technician's on-site check-in.
 */
export function CustomerLocationCard({
  customerId,
  location,
  mapNodeId,
  canEdit,
  canSeeMap,
  hidden = false,
  area,
  requestedAt,
  canRequest = false,
}: {
  customerId: string;
  location: CustomerLocation | null | undefined;
  mapNodeId: string | null | undefined;
  canEdit: boolean;
  canSeeMap: boolean;
  /** Saved, but this person may not see the exact spot. */
  hidden?: boolean;
  area?: string | null;
  requestedAt?: string | null;
  /** May ask the customer to share it (support, technicians, front desk). */
  canRequest?: boolean;
}) {
  const qc = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [lat, setLat] = useState("");
  const [lng, setLng] = useState("");
  const [locating, setLocating] = useState(false);
  const nodes = useQuery({ queryKey: ["network-map"], queryFn: infraApi.map, enabled: canSeeMap && canEdit, staleTime: 60_000 });
  const done = () => {
    void qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
    void qc.invalidateQueries({ queryKey: ["network-map"] });
    void qc.invalidateQueries({ queryKey: ["network-outage-areas"] });
  };

  const save = useMutation({
    mutationFn: (p: { latitude: number; longitude: number; accuracyM?: number | null }) => infraApi.setCustomerLocation(customerId, p),
    onSuccess: () => (toast.success("Location saved"), setEditing(false), done()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const clear = useMutation({
    mutationFn: () => infraApi.clearCustomerLocation(customerId),
    onSuccess: () => (toast.success("Location removed"), done()),
    onError: (e) => toast.error(errorMessage(e)),
  });
  const ask = useMutation({
    mutationFn: () => infraApi.requestCustomerLocation(customerId),
    onSuccess: () => {
      toast.success("Asked. They get a notice in the app and an SMS with a link; you'll see the home here once they share it.");
      void qc.invalidateQueries({ queryKey: ["admin", "customer", customerId] });
    },
    onError: (e) => toast.error(errorMessage(e)),
  });
  const link = useMutation({
    mutationFn: (id: string | null) => infraApi.setCustomerMapNode(customerId, id),
    onSuccess: () => (toast.success("Saved"), done()),
    onError: (e) => toast.error(errorMessage(e)),
  });

  const useHere = async () => {
    setLocating(true);
    try {
      const p = await currentPosition();
      save.mutate({ latitude: p.lat, longitude: p.lng, accuracyM: p.accuracyM });
    } catch (e) {
      toast.error(e instanceof Error ? e.message : "Couldn't get your location");
    } finally {
      setLocating(false);
    }
  };

  const typed = Number(lat);
  const typedLng = Number(lng);
  const typedOk = lat.trim() !== "" && lng.trim() !== "" && Number.isFinite(typed) && Number.isFinite(typedLng) && Math.abs(typed) <= 90 && Math.abs(typedLng) <= 180;
  const linkable = (nodes.data?.nodes ?? []).filter((n) => ["splitter", "closure", "cabinet", "ap", "tower", "olt", "pole"].includes(n.kind));
  const node = (nodes.data?.nodes ?? []).find((n) => n.id === mapNodeId);

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-labelledby="loc-h">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="loc-h" className="flex items-center gap-2 font-semibold">
            <MapPin className="h-4 w-4 text-muted-foreground" aria-hidden /> Home location
          </h2>
          {location ? (
            <p className="mt-1 text-sm">
              <a
                className="underline tabular-nums"
                href={`https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=18/${location.latitude}/${location.longitude}`}
                target="_blank"
                rel="noreferrer noopener"
              >
                {location.latitude.toFixed(5)}, {location.longitude.toFixed(5)}
              </a>
              {location.accuracyM != null && <span className="text-muted-foreground"> · within {location.accuracyM} m</span>}
              <br />
              <span className="text-xs text-muted-foreground">
                {location.source ? LOCATION_SOURCE_LABELS[location.source] : "Saved"}
                {location.at ? `, ${formatDate(location.at)}` : ""}
                {location.area ? ` · area ${location.area}` : ""}
              </span>
            </p>
          ) : hidden ? (
            <p className="mt-1 text-sm text-muted-foreground">
              Saved{area ? ` (area ${area})` : ""}. Only staff with "See home locations", or someone assigned a job or ticket for this customer, can see the exact spot.
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">
              Not placed yet. It is filled in when a technician checks in at the home, or when the customer shares it from their app.
            </p>
          )}
          {requestedAt && (
            <p className="mt-1 text-xs text-warning">Asked the customer to share it {formatDate(requestedAt)}; waiting for them.</p>
          )}
        </div>
        {canRequest && !hidden && (!location || location.source === "customer" || location.source === "import") && !canEdit && (
          <Button size="sm" variant="outline" onClick={() => ask.mutate()} disabled={ask.isPending}>
            {location ? "Ask them to share again" : "Ask the customer to share it"}
          </Button>
        )}
        {canEdit && (
          <div className="flex flex-wrap gap-2">
            {canRequest && (!location || location.source === "customer" || location.source === "import") && (
              <Button size="sm" variant="outline" onClick={() => ask.mutate()} disabled={ask.isPending}>
                {location ? "Ask them to share again" : "Ask the customer"}
              </Button>
            )}
            <Button size="sm" variant="outline" onClick={useHere} disabled={locating || save.isPending}>
              {locating ? <Loader2 className="mr-1 h-4 w-4 animate-spin" /> : <Crosshair className="mr-1 h-4 w-4" />}
              I'm at the home now
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing((v) => !v)}>
              Type coordinates
            </Button>
            {location && (
              <Button size="sm" variant="ghost" className="text-danger" onClick={() => clear.mutate()} disabled={clear.isPending}>
                Remove
              </Button>
            )}
          </div>
        )}
      </div>

      {editing && canEdit && (
        <form
          className="mt-3 flex flex-wrap items-end gap-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (typedOk) save.mutate({ latitude: typed, longitude: typedLng });
          }}
        >
          <div>
            <Label htmlFor="loc-lat" className="text-xs">Latitude</Label>
            <Input id="loc-lat" inputMode="decimal" value={lat} onChange={(e) => setLat(e.target.value)} placeholder="-1.28638" className="w-36" />
          </div>
          <div>
            <Label htmlFor="loc-lng" className="text-xs">Longitude</Label>
            <Input id="loc-lng" inputMode="decimal" value={lng} onChange={(e) => setLng(e.target.value)} placeholder="36.81723" className="w-36" />
          </div>
          <Button type="submit" size="sm" disabled={!typedOk || save.isPending}>Save</Button>
          <p className="w-full text-xs text-muted-foreground">Tip: in Google Maps, long-press the home and copy the two numbers shown.</p>
        </form>
      )}

      {canSeeMap && (
        <div className="mt-4 border-t border-border pt-3">
          <Label htmlFor="loc-node" className="text-sm">Served by (splitter, closure or access point)</Label>
          {canEdit ? (
            <select
              id="loc-node"
              className="mt-1 h-9 w-full max-w-md rounded-md border border-input bg-background px-3 text-sm"
              value={mapNodeId ?? ""}
              onChange={(e) => link.mutate(e.target.value || null)}
              disabled={link.isPending || nodes.isLoading}
            >
              <option value="">Not linked</option>
              {linkable.map((n) => (
                <option key={n.id} value={n.id}>
                  {n.name} ({MAP_NODE_LABELS[n.kind]})
                </option>
              ))}
            </select>
          ) : (
            <p className="mt-1 text-sm text-muted-foreground">{node ? `${node.name} (${MAP_NODE_LABELS[node.kind]})` : mapNodeId ? "Linked" : "Not linked"}</p>
          )}
          <p className="mt-1 text-xs text-muted-foreground">Linking homes to their splitter groups outage reports by the box that failed, not just by area.</p>
        </div>
      )}
    </section>
  );
}
