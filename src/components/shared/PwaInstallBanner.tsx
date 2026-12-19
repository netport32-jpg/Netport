import { useState } from "react";
import { Download, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useInstallPrompt } from "@/lib/install-prompt";
import { isTenantSurface } from "@/lib/tenant-host";

const KEY = "np_pwa_dismiss";

/** Small install prompt on an ISP's portal, when the browser can install it. */
export function PwaInstallBanner({ appName }: { appName?: string }) {
  const { install } = useInstallPrompt();
  const [dismissed, setDismissed] = useState(() => sessionStorage.getItem(KEY) === "1");

  if (!install || dismissed || !isTenantSurface()) return null;

  return (
    <div className="fixed inset-x-3 bottom-20 z-40 mx-auto flex max-w-md items-center gap-3 rounded-xl border border-border bg-card p-3 shadow-lg md:bottom-6">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">Install {appName || "this app"}</p>
        <p className="text-xs text-muted-foreground">Keep it on your home screen to pay and get help faster.</p>
      </div>
      <Button size="sm" onClick={() => void install()}>
        <Download className="mr-1 h-3.5 w-3.5" /> Install
      </Button>
      <button
        type="button"
        className="rounded-md p-1 text-muted-foreground hover:bg-muted"
        aria-label="Dismiss"
        onClick={() => {
          sessionStorage.setItem(KEY, "1");
          setDismissed(true);
        }}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
