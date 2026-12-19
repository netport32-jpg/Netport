import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Loader2, MessageCircle, Unplug, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { whatsappApi } from "@/lib/s9-api";

interface FbLoginResponse {
  authResponse?: { code?: string } | null;
  status?: string;
}
interface FbSdk {
  init(o: { appId: string; autoLogAppEvents: boolean; xfbml: boolean; version: string }): void;
  login(cb: (r: FbLoginResponse) => void, o: Record<string, unknown>): void;
}
declare global {
  interface Window {
    FB?: FbSdk;
    fbAsyncInit?: () => void;
  }
}

/** Loads Meta's JS SDK once, on demand (it is only needed on this card). */
function loadFacebookSdk(appId: string, version: string): Promise<FbSdk> {
  if (window.FB) return Promise.resolve(window.FB);
  return new Promise((resolve, reject) => {
    window.fbAsyncInit = () => {
      window.FB!.init({ appId, autoLogAppEvents: true, xfbml: false, version });
      resolve(window.FB!);
    };
    const s = document.createElement("script");
    s.src = "https://connect.facebook.net/en_US/sdk.js";
    s.async = true;
    s.defer = true;
    s.crossOrigin = "anonymous";
    s.onerror = () => reject(new Error("Couldn't load Facebook. Check your connection or ad blocker."));
    document.body.appendChild(s);
  });
}

interface SignupData {
  wabaId: string;
  phoneNumberId: string;
  businessId?: string;
}

const isFacebookOrigin = (origin: string) => {
  try {
    const host = new URL(origin).hostname;
    return host === "facebook.com" || host.endsWith(".facebook.com");
  } catch {
    return false;
  }
};

/**
 * WhatsApp Embedded Signup (§19.1): the ISP connects its own number in Meta's popup; we get a
 * short-lived code plus the WABA and phone ids, and the API finishes the setup server-side.
 */
export function WhatsappConnectCard({ canManage }: { canManage: boolean }) {
  const qc = useQueryClient();
  const status = useQuery({ queryKey: ["whatsapp"], queryFn: whatsappApi.status });
  const [busy, setBusy] = useState(false);
  const [confirmDisconnect, setConfirmDisconnect] = useState(false);
  const signup = useRef<SignupData | null>(null);

  // Meta posts the chosen WABA / phone number to the opener window.
  useEffect(() => {
    const onMessage = (e: MessageEvent) => {
      if (!isFacebookOrigin(e.origin) || typeof e.data !== "string") return;
      try {
        const msg = JSON.parse(e.data) as { type?: string; event?: string; data?: { waba_id?: string; phone_number_id?: string; business_id?: string; current_step?: string; error_message?: string } };
        if (msg.type !== "WA_EMBEDDED_SIGNUP") return;
        if (msg.event?.startsWith("FINISH") && msg.data?.waba_id && msg.data.phone_number_id) {
          signup.current = { wabaId: msg.data.waba_id, phoneNumberId: msg.data.phone_number_id, businessId: msg.data.business_id };
        } else if (msg.event === "CANCEL") {
          toast.info("WhatsApp setup was cancelled.");
        } else if (msg.event === "ERROR") {
          toast.error(msg.data?.error_message ?? "WhatsApp setup failed in Meta's window.");
        }
      } catch {
        /* not JSON: other SDK traffic */
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, []);

  const connect = useMutation({
    mutationFn: whatsappApi.connect,
    onSuccess: (data) => {
      qc.setQueryData(["whatsapp"], data);
      toast.success("WhatsApp connected");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const disconnect = useMutation({
    mutationFn: whatsappApi.disconnect,
    onSuccess: (data) => {
      qc.setQueryData(["whatsapp"], data);
      toast.success("WhatsApp disconnected");
    },
    onError: (err) => toast.error(errorMessage(err)),
  });

  const start = async () => {
    const s = status.data;
    if (!s?.available || !s.appId || !s.configId) return;
    setBusy(true);
    signup.current = null;
    try {
      const FB = await loadFacebookSdk(s.appId, s.graphVersion);
      FB.login(
        (res) => {
          const code = res.authResponse?.code;
          // The postMessage with the ids can land just after the callback.
          window.setTimeout(() => {
            setBusy(false);
            const ids = signup.current;
            if (!code) return;
            if (!ids) {
              toast.error("Meta didn't share which number you picked. Please try again.");
              return;
            }
            connect.mutate({ code, ...ids });
          }, 400);
        },
        { config_id: s.configId, response_type: "code", override_default_response_type: true, extras: { setup: {}, sessionInfoVersion: "3" } },
      );
    } catch (err) {
      setBusy(false);
      toast.error(errorMessage(err));
    }
  };

  const s = status.data;

  return (
    <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
      <div className="flex items-start gap-3">
        <span className="grid h-10 w-10 shrink-0 place-items-center rounded-lg bg-success/15 text-success"><MessageCircle className="h-5 w-5" /></span>
        <div className="min-w-0 flex-1">
          <h2 className="font-semibold">WhatsApp</h2>
          <p className="text-sm text-muted-foreground">Customers message your own WhatsApp number; the assistant answers and hands over to your team.</p>
        </div>
      </div>

      <div className="mt-4">
        {status.isLoading ? (
          <Skeleton className="h-16 w-full" />
        ) : status.error ? (
          <Alert variant="destructive"><AlertDescription>{errorMessage(status.error)}</AlertDescription></Alert>
        ) : s?.connected ? (
          <div className="space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
              <div>
                <p className="flex items-center gap-1.5 font-medium">
                  {s.status === "connected" ? <CheckCircle2 className="h-4 w-4 text-success" /> : <AlertTriangle className="h-4 w-4 text-warning" />}
                  {s.displayPhone ?? s.phoneNumberId}
                  {s.verifiedName ? <span className="text-muted-foreground">· {s.verifiedName}</span> : null}
                </p>
                <p className="mt-0.5 text-xs text-muted-foreground">
                  Connected {relativeTime(s.connectedAt)}
                  {s.lastInboundAt ? ` · last message ${relativeTime(s.lastInboundAt)}` : " · no messages yet"}
                </p>
              </div>
              {canManage && (
                <Button variant="outline" size="sm" onClick={() => setConfirmDisconnect(true)} disabled={disconnect.isPending}>
                  <Unplug className="mr-1.5 h-4 w-4" />Disconnect
                </Button>
              )}
            </div>
            {s.status !== "connected" && (
              <Alert variant="destructive">
                <AlertTitle>Messages are not going out</AlertTitle>
                <AlertDescription>{s.lastError ?? "Meta rejected our last message."} Reconnect the number to fix it.</AlertDescription>
              </Alert>
            )}
            {canManage && s.status !== "connected" && s.available && (
              <Button onClick={start} disabled={busy || connect.isPending}>{busy || connect.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Reconnect</Button>
            )}
          </div>
        ) : !s?.available ? (
          <p className="text-sm text-muted-foreground">WhatsApp connection isn't switched on for this platform yet. Your in-app chat still works.</p>
        ) : (
          <div className="space-y-3">
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>Use a number that isn't on the WhatsApp app (or move it over in Meta's window).</li>
              <li>You'll sign in with Facebook and pick or create your business there.</li>
              <li>Meta bills conversations to your business; replies within 24 hours of a customer message are free.</li>
            </ul>
            {canManage ? (
              <Button onClick={start} disabled={busy || connect.isPending}>
                {busy || connect.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <MessageCircle className="mr-2 h-4 w-4" />}
                {connect.isPending ? "Finishing setup…" : "Connect WhatsApp"}
              </Button>
            ) : (
              <p className="text-sm text-muted-foreground">Ask an administrator to connect your number.</p>
            )}
          </div>
        )}
      </div>

      <AlertDialog open={confirmDisconnect} onOpenChange={setConfirmDisconnect}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Disconnect WhatsApp?</AlertDialogTitle>
            <AlertDialogDescription>Customers' WhatsApp messages will stop reaching the inbox. You can reconnect the same number later.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep connected</AlertDialogCancel>
            <AlertDialogAction onClick={() => disconnect.mutate()}>Disconnect</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  );
}
