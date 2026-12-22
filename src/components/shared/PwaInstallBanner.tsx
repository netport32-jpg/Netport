import { useState } from "react";
import { Link } from "react-router-dom";
import { Download, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { phoneKind, runningAsApp, useInstallPrompt } from "@/lib/install-prompt";
import { isTenantSurface } from "@/lib/tenant-host";

/**
 * Small install prompt on an ISP's pages. Where the browser can install (Android Chrome, desktop),
 * one tap installs; on an iPhone, which has no install prompt, it links to the step-by-step page.
 * `app="staff"` is the staff console's version, remembered separately from the customer one.
 */
export function PwaInstallBanner({ appName, app = "customer" }: { appName?: string; app?: "customer" | "staff" }) {
  const { install } = useInstallPrompt();
  const key = app === "staff" ? "np_pwa_dismiss_staff" : "np_pwa_dismiss";
  // Staff dismiss for good on this device; customers just for this visit.
  const store = app === "staff" ? localStorage : sessionStorage;
  const [dismissed, setDismissed] = useState(() => store.getItem(key) === "1");
  const [ios] = useState(() => phoneKind() === "ios");

  if (dismissed || !isTenantSurface() || runningAsApp() || (!install && !ios)) return null;

  const name = appName && appName !== "NetPort" ? appName : "this app";
  const title = app === "staff" ? `Install the ${appName && appName !== "NetPort" ? `${appName} ` : ""}staff app` : `Install ${name}`;
  const blurb =
    app === "staff"
      ? "Keep the console on your phone's home screen for tickets, customers and the network on the go."
      : "Keep it on your home screen to pay and get help faster.";

  return (
    <div className="fixed inset-x-3 bottom-20 z-40 mx-auto flex max-w-md items-center gap-3 rounded-xl border border-border bg-card p-3 shadow-lg md:bottom-6">
      <div className="min-w-0 flex-1">
        <p className="text-sm font-semibold">{title}</p>
        <p className="text-xs text-muted-foreground">{blurb}</p>
      </div>
      {install ? (
        <Button size="sm" onClick={() => void install()}>
          <Download className="mr-1 h-3.5 w-3.5" /> Install
        </Button>
      ) : (
        <Button size="sm" asChild>
          <Link to={app === "staff" ? "/install?app=staff" : "/install"}>How to</Link>
        </Button>
      )}
      <button
        type="button"
        className="rounded-md p-1 text-muted-foreground hover:bg-muted"
        aria-label="Dismiss"
        onClick={() => {
          store.setItem(key, "1");
          setDismissed(true);
        }}
      >
        <X className="h-4 w-4" />
      </button>
    </div>
  );
}
