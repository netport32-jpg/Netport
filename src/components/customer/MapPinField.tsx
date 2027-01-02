import { useEffect, useRef } from "react";
import L from "leaflet";
import "leaflet/dist/leaflet.css";
import { Button } from "@/components/ui/button";
import type { Spot } from "@/components/connect/LocationField";

const NAIROBI: L.LatLngTuple = [-1.286389, 36.817223];

/** Tap the map to say where the new home is, for people who aren't standing there. Loaded only when opened. */
export default function MapPinField({ value, start, onChange }: { value: Spot | null; start?: { lat: number; lng: number } | null; onChange: (s: Spot) => void }) {
  const el = useRef<HTMLDivElement>(null);
  const map = useRef<L.Map | null>(null);
  const pin = useRef<L.CircleMarker | null>(null);
  const change = useRef(onChange);
  change.current = onChange;
  // Read once: moving the map under the customer's finger would lose their place.
  const first = useRef(value ?? start ?? null);

  useEffect(() => {
    if (!el.current) return;
    const at = first.current;
    const m = L.map(el.current).setView(at ? [at.lat, at.lng] : NAIROBI, at ? 15 : 11);
    L.tileLayer(import.meta.env.VITE_MAP_TILE_URL || "https://tile.openstreetmap.org/{z}/{x}/{y}.png", { maxZoom: 19, attribution: import.meta.env.VITE_MAP_ATTRIBUTION || "&copy; <a href=\"https://www.openstreetmap.org/copyright\">OpenStreetMap</a> contributors" }).addTo(m);
    m.on("click", (e: L.LeafletMouseEvent) => change.current({ lat: e.latlng.lat, lng: e.latlng.lng, accuracyM: 0 }));
    map.current = m;
    return () => {
      map.current = null;
      pin.current = null;
      m.remove();
    };
  }, []);

  useEffect(() => {
    pin.current?.remove();
    pin.current = value && map.current ? L.circleMarker([value.lat, value.lng], { radius: 11, weight: 4, color: "#fff", fillColor: "#dc2626", fillOpacity: 1 }).addTo(map.current) : null;
  }, [value]);

  return (
    <div className="space-y-2">
      <div ref={el} className="relative z-0 h-72 w-full overflow-hidden rounded-xl border border-border" role="application" aria-label="Map. Tap your new home." />
      <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-muted-foreground">
        <p aria-live="polite">{value ? "Pin placed. Tap somewhere else to move it." : "Move the map, then tap your new home."}</p>
        {/* The same without a mouse or a finger: arrow keys move the map. */}
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => {
            const c = map.current?.getCenter();
            if (c) onChange({ lat: c.lat, lng: c.lng, accuracyM: 0 });
          }}
        >
          Put the pin in the middle
        </Button>
      </div>
    </div>
  );
}
