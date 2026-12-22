import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MapPin, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, errorMessage, getMe } from "@/lib/api";
import { currentPosition } from "@/lib/geolocation";

const DISMISS_KEY = "np:share-location-dismissed";

/**
 * "Share your home location": asked once, only while the ISP has no location for the home.
 * Helps the ISP send technicians to the right place and spot outages in the area quickly.
 */
export function ShareLocationCard() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: getMe });
  const [dismissed, setDismissed] = useState(() => {
    try {
      return localStorage.getItem(DISMISS_KEY) === "1";
    } catch {
      return false;
    }
  });
  const [err, setErr] = useState<string | null>(null);
  const share = useMutation({
    mutationFn: async () => {
      const p = await currentPosition();
      return api.post<{ saved: boolean }>("/me/location", { latitude: p.lat, longitude: p.lng, accuracyM: p.accuracyM });
    },
    onSuccess: () => {
      setErr(null);
      void qc.invalidateQueries({ queryKey: ["me"] });
    },
    onError: (e) => setErr(e instanceof Error && !("status" in e) ? e.message : errorMessage(e)),
  });

  if (share.isSuccess) {
    return (
      <section className="rounded-xl border border-border bg-card p-4 text-sm" aria-live="polite">
        <p className="font-semibold">Thanks, location saved.</p>
        <p className="text-muted-foreground">We'll use it to reach you faster when something needs fixing.</p>
      </section>
    );
  }
  if (dismissed || !me.data || me.data.location) return null;

  return (
    <section className="relative rounded-xl border border-border bg-card p-4" aria-labelledby="share-loc-h">
      <button
        type="button"
        aria-label="Not now"
        className="absolute right-2 top-2 rounded p-1 text-muted-foreground hover:bg-muted"
        onClick={() => {
          setDismissed(true);
          try {
            localStorage.setItem(DISMISS_KEY, "1");
          } catch {
            /* private mode */
          }
        }}
      >
        <X className="h-4 w-4" />
      </button>
      <div className="flex gap-3 pr-6">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-sunken">
          <MapPin className="h-5 w-5" aria-hidden />
        </span>
        <div className="space-y-2">
          <h2 id="share-loc-h" className="text-sm font-semibold">Are you at home? Share your location</h2>
          <p className="text-sm text-muted-foreground">
            It helps our technicians find you and lets us spot outages on your street sooner. We only save it once, and only for your service.
          </p>
          <Button size="sm" onClick={() => share.mutate()} disabled={share.isPending}>
            {share.isPending && <Loader2 className="mr-1 h-4 w-4 animate-spin" />}
            Share my home location
          </Button>
          {err && <p className="text-sm text-danger" role="alert">{err}</p>}
        </div>
      </div>
    </section>
  );
}
