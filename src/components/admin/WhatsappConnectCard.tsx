import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { CheckCircle2, Copy, Loader2, MessageCircle, Unplug, AlertTriangle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Skeleton } from "@/components/ui/skeleton";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { whatsappApi, type WhatsappProviderConnect } from "@/lib/s9-api";

const PROVIDER_NAME = { meta: "Meta (direct)", dialog360: "360dialog", twilio: "Twilio" } as const;

/**
 * For ISPs who already have WhatsApp at 360dialog or Twilio. Meta directly is cheapest (no middleman
 * fee); 360dialog charges a flat monthly fee; Twilio adds about US$0.005 per message each way.
 */
function ProviderConnectForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const [provider, setProvider] = useState<"dialog360" | "twilio">("dialog360");
  const [f, setF] = useState({ apiKey: "", displayPhone: "", accountSid: "", authToken: "", fromNumber: "" });
  const set = (k: keyof typeof f) => (e: React.ChangeEvent<HTMLInputElement>) => setF((v) => ({ ...v, [k]: e.target.value }));
  const save = useMutation({
    mutationFn: (body: WhatsappProviderConnect) => whatsappApi.connectProvider(body),
    onSuccess: (data) => {
      qc.setQueryData(["whatsapp"], data);
      toast.success("WhatsApp connected");
      onDone();
    },
    onError: (err) => toast.error(errorMessage(err)),
  });
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    save.mutate(
      provider === "dialog360"
        ? { provider, apiKey: f.apiKey, displayPhone: f.displayPhone }
        : { provider, accountSid: f.accountSid, authToken: f.authToken, fromNumber: f.fromNumber },
    );
  };
  return (
    <form onSubmit={submit} className="space-y-3 rounded-lg border border-border p-3">
      <div className="flex gap-2" role="radiogroup" aria-label="Provider">
        {(["dialog360", "twilio"] as const).map((p) => (
          <Button key={p} type="button" size="sm" variant={provider === p ? "default" : "outline"} role="radio" aria-checked={provider === p} onClick={() => setProvider(p)}>
            {PROVIDER_NAME[p]}
          </Button>
        ))}
      </div>
      {provider === "dialog360" ? (
        <>
          <p className="text-xs text-muted-foreground">360dialog Hub → your number → API key. We point the number's messages at NetPort for you.</p>
          <div className="space-y-1"><Label htmlFor="wa-d360-key">API key</Label><Input id="wa-d360-key" type="password" autoComplete="off" value={f.apiKey} onChange={set("apiKey")} required /></div>
          <div className="space-y-1"><Label htmlFor="wa-d360-phone">WhatsApp number</Label><Input id="wa-d360-phone" inputMode="tel" placeholder="+254712345678" value={f.displayPhone} onChange={set("displayPhone")} required /></div>
        </>
      ) : (
        <>
          <p className="text-xs text-muted-foreground">Twilio Console → Account info. After connecting, paste the link we show into your WhatsApp sender's "A message comes in" setting.</p>
          <div className="space-y-1"><Label htmlFor="wa-tw-sid">Account SID</Label><Input id="wa-tw-sid" autoComplete="off" placeholder="AC…" value={f.accountSid} onChange={set("accountSid")} required /></div>
          <div className="space-y-1"><Label htmlFor="wa-tw-token">Auth token</Label><Input id="wa-tw-token" type="password" autoComplete="off" value={f.authToken} onChange={set("authToken")} required /></div>
          <div className="space-y-1"><Label htmlFor="wa-tw-from">WhatsApp sender number</Label><Input id="wa-tw-from" inputMode="tel" placeholder="+254712345678" value={f.fromNumber} onChange={set("fromNumber")} required /></div>
        </>
      )}
      <Button type="submit" disabled={save.isPending}>{save.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Check and connect</Button>
    </form>
  );
}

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
  const [showProviderForm, setShowProviderForm] = useState(false);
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
                  {PROVIDER_NAME[s.provider ?? "meta"]} · Connected {relativeTime(s.connectedAt)}
                  {s.lastInboundAt ? ` · last message ${relativeTime(s.lastInboundAt)}` : " · no messages yet"}
                </p>
              </div>
              {canManage && (
                <Button variant="outline" size="sm" onClick={() => setConfirmDisconnect(true)} disabled={disconnect.isPending}>
                  <Unplug className="mr-1.5 h-4 w-4" />Disconnect
                </Button>
              )}
            </div>
            {canManage && s.provider === "twilio" && s.webhookUrl && (
              <div className="space-y-1 rounded-lg border border-border bg-surface-sunken p-3 text-sm">
                <p>In Twilio, open your WhatsApp sender and set <strong>A message comes in</strong> to this link (HTTP POST). Keep it private.</p>
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() => navigator.clipboard.writeText(s.webhookUrl!).then(() => toast.success("Link copied"))}
                >
                  <Copy className="mr-1.5 h-4 w-4" />Copy link
                </Button>
              </div>
            )}
            {s.status !== "connected" && (
              <Alert variant="destructive">
                <AlertTitle>Messages are not going out</AlertTitle>
                <AlertDescription>{s.lastError ?? "WhatsApp rejected our last message."} Reconnect the number to fix it.</AlertDescription>
              </Alert>
            )}
            {canManage && s.status !== "connected" && s.provider !== "meta" && (
              showProviderForm ? <ProviderConnectForm onDone={() => setShowProviderForm(false)} /> : <Button onClick={() => setShowProviderForm(true)}>Reconnect</Button>
            )}
            {canManage && s.status !== "connected" && s.provider === "meta" && s.available && (
              <Button onClick={start} disabled={busy || connect.isPending}>{busy || connect.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null}Reconnect</Button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground">
              <li>Use a number that isn't on the WhatsApp app (or move it over during setup).</li>
              <li>WhatsApp bills your business directly: each number gets 1,000 replies a month free, then about KSh 0.52 per reply in Kenya. Messages you start (reminders, promotions) cost more.</li>
              <li>Connecting through Meta directly is cheapest. Use 360dialog or Twilio only if your number is already there.</li>
            </ul>
            {!canManage ? (
              <p className="text-sm text-muted-foreground">Ask an administrator to connect your number.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {s?.available && (
                  <Button onClick={start} disabled={busy || connect.isPending}>
                    {busy || connect.isPending ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : <MessageCircle className="mr-2 h-4 w-4" />}
                    {connect.isPending ? "Finishing setup…" : "Connect with Meta"}
                  </Button>
                )}
                <Button variant={s?.available ? "outline" : "default"} onClick={() => setShowProviderForm((v) => !v)}>
                  I use 360dialog or Twilio
                </Button>
              </div>
            )}
            {canManage && showProviderForm && <ProviderConnectForm onDone={() => setShowProviderForm(false)} />}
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
