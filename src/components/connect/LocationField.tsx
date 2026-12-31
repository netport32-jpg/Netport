import { useState } from "react";
import { Check, Loader2, MapPin } from "lucide-react";
import { Button } from "@/components/ui/button";
import { currentPosition } from "@/lib/geolocation";

export type Spot = { lat: number; lng: number; accuracyM: number };

/** Optional: saying no, or a phone that can't find itself, never stops the request. */
export function LocationField({ value, onChange }: { value: Spot | null; onChange: (v: Spot | null) => void }) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState<string | null>(null);

  const find = async () => {
    setBusy(true);
    setNote(null);
    try {
      onChange(await currentPosition());
    } catch (e) {
      setNote(`${e instanceof Error ? e.message : "Couldn't get your location."} You can also carry on without it.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-2 rounded-xl border border-border bg-card p-4">
      <p className="text-sm text-muted-foreground" id="location-why">
        Are you at the place now? Your location helps the technician find it and check if we reach it. This is optional.
      </p>
      <div aria-live="polite">
        {value ? (
          <div className="flex items-center justify-between gap-3">
            <p className="flex items-center gap-2 text-sm font-medium">
              <Check className="h-4 w-4 shrink-0 text-success" aria-hidden />
              Location added, right to about {value.accuracyM} m
            </p>
            <Button type="button" variant="ghost" size="lg" onClick={() => onChange(null)} aria-label="Remove my location">
              Remove
            </Button>
          </div>
        ) : (
          <Button type="button" variant="outline" size="lg" className="w-full" onClick={() => void find()} disabled={busy} aria-describedby="location-why">
            {busy ? <Loader2 className="animate-spin" aria-hidden /> : <MapPin aria-hidden />}
            {busy ? "Finding you…" : "Use my location"}
          </Button>
        )}
        {note && <p className="mt-2 text-sm text-warning">{note}</p>}
      </div>
    </div>
  );
}
