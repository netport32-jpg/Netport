import { useMutation } from "@tanstack/react-query";
import { Gauge, RotateCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { toast } from "@/hooks/use-toast";
import { api, errorMessage } from "@/lib/api";

/**
 * Restart my router and test my speed: each appears only when the ISP turns it on. The speed
 * test opens the ISP's chosen page in a new tab; NetPort doesn't run or record the test.
 */
export function RouterActionsCard({ canReboot, speedTestUrl, managed }: { canReboot: boolean; speedTestUrl: string | null | undefined; managed: boolean }) {
  const reboot = useMutation({
    mutationFn: () => api.post("/me/router/reboot"),
    onSuccess: () => toast({ title: "Restarting your router", description: "Internet drops for 1–3 minutes, then comes back by itself." }),
    onError: (e) => toast({ title: "Couldn't restart", description: errorMessage(e), variant: "destructive" }),
  });
  const showReboot = canReboot && managed;
  if (!showReboot && !speedTestUrl) return null;
  return (
    <section className="grid gap-3 sm:grid-cols-2">
      {showReboot && (
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <p className="font-semibold">Internet slow or stuck?</p>
          <p className="mt-1 text-sm text-muted-foreground">Restarting the router fixes most problems. You'll be offline for a few minutes.</p>
          <Button
            size="lg"
            variant="outline"
            className="mt-4 w-full"
            disabled={reboot.isPending || reboot.isSuccess}
            onClick={() => {
              if (window.confirm("Restart your router now? Everyone on your Wi-Fi goes offline for a few minutes.")) reboot.mutate();
            }}
          >
            <RotateCw className="mr-2 h-4 w-4" /> {reboot.isSuccess ? "Restart sent" : reboot.isPending ? "Sending…" : "Restart my router"}
          </Button>
        </div>
      )}
      {speedTestUrl && (
        <div className="rounded-xl border border-border bg-card p-5 shadow-xs">
          <p className="font-semibold">Check your speed</p>
          <p className="mt-1 text-sm text-muted-foreground">For a fair result, test on a device near the router with other downloads stopped.</p>
          <Button asChild size="lg" variant="outline" className="mt-4 w-full">
            <a href={speedTestUrl} target="_blank" rel="noopener noreferrer">
              <Gauge className="mr-2 h-4 w-4" /> Test my speed
            </a>
          </Button>
        </div>
      )}
    </section>
  );
}
