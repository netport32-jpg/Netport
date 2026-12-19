import { useQuery } from "@tanstack/react-query";
import { Wifi, WifiOff } from "lucide-react";
import { Skeleton } from "@/components/ui/skeleton";
import { UsagePanel } from "@/components/usage/UsagePanel";
import { formatBytes, formatDuration, usageApi } from "@/lib/s9-api";
import { useAuth } from "@/stores/auth";

const me = usageApi("/me");

export default function UsagePage() {
  const account = useAuth((s) => s.session?.user.accountNumber) ?? "account";
  const live = useQuery({ queryKey: ["usage-live"], queryFn: me.live, refetchInterval: 30_000 });
  const s = live.data?.sessions[0];

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Usage</h1>
        <p className="text-base text-muted-foreground">When you were online, how much you used, and why the line dropped.</p>
      </header>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs" aria-live="polite">
        {live.isLoading ? (
          <Skeleton className="h-14 w-full" />
        ) : live.data?.online && s ? (
          <div className="flex flex-wrap items-center gap-4">
            <span className="grid h-12 w-12 place-items-center rounded-full bg-success/15 text-success"><Wifi className="h-6 w-6" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-lg font-semibold">Online now</p>
              <p className="text-sm text-muted-foreground">
                For {formatDuration(s.durationSeconds)}
                {live.data.profile ? ` · ${live.data.profile.plan}, up to ${live.data.profile.downMbps} Mbps` : ""}
              </p>
            </div>
            <div className="text-right text-sm">
              <p className="num font-semibold">↓ {formatBytes(s.downloadBytes)}</p>
              <p className="num text-muted-foreground">↑ {formatBytes(s.uploadBytes)}</p>
            </div>
          </div>
        ) : (
          <div className="flex items-center gap-4">
            <span className="grid h-12 w-12 place-items-center rounded-full bg-muted text-muted-foreground"><WifiOff className="h-6 w-6" /></span>
            <div>
              <p className="text-lg font-semibold">Not connected right now</p>
              <p className="text-sm text-muted-foreground">Your last sessions and why they ended are listed below.</p>
            </div>
          </div>
        )}
      </section>

      <UsagePanel base="/me" fileStem={account} />
    </div>
  );
}
