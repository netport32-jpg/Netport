import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, MapPin, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { api, errorMessage, getMe } from "@/lib/api";
import { currentPosition } from "@/lib/geolocation";
import { cn } from "@/lib/utils";

const DISMISS_KEY = "np:share-location-dismissed";

/**
 * "Share your home location": asked once, only while the ISP has no location for the home.
 * Helps the ISP send technicians to the right place and spot outages in the area quickly.
 */
export function ShareLocationCard() {
  const qc = useQueryClient();
  const me = useQuery({ queryKey: ["me"], queryFn: getMe });
  // Opened from the "please share your location" SMS or notice, or the ISP is waiting for it.
  const [params] = useSearchParams();
  const fromLink = params.get("share") === "location";
  const requested = fromLink || !!me.data?.locationRequestedAt;
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (fromLink && me.data) ref.current?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [fromLink, me.data]);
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
  if (!me.data) return null;
  if (!requested && (dismissed || me.data.location)) return null;

  return (
    <section
      ref={ref}
      className={cn("relative rounded-xl border bg-card p-4", requested ? "border-primary ring-2 ring-primary/30" : "border-border")}
      aria-labelledby="share-loc-h"
    >
      {!requested && (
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
      )}
      <div className="flex gap-3 pr-6">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-surface-sunken">
          <MapPin className="h-5 w-5" aria-hidden />
        </span>
        <div className="space-y-2">
          <h2 id="share-loc-h" className="text-sm font-semibold">
            {requested ? "We need your home location" : "Are you at home? Share your location"}
          </h2>
          <p className="text-sm text-muted-foreground">
            {requested
              ? "Our team asked for it so a technician can find your home. Tap the button while you're at home; your phone will ask to allow location."
              : "It helps our technicians find you and lets us spot outages on your street sooner. We only save it once, and only for your service."}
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
