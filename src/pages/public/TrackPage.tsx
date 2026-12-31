import { useCallback, useEffect, useState } from "react";
import { useLocation, useParams } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2 } from "lucide-react";
import { CallButton, ConnectShell, LoadingBlocks, Notice } from "@/components/connect/ConnectShell";
import { useIsp } from "@/components/connect/use-isp";
import { PayCard } from "@/components/connect/PayCard";
import { TrackSteps, VisitCard } from "@/components/connect/TrackSteps";
import { copyText } from "@/components/customer/helpers";
import { Button } from "@/components/ui/button";
import { errorMessage, isApiError } from "@/lib/api";
import { connectApi, ownPath, pollEvery, tenantQuery, type TrackPayment, type Tracking } from "@/lib/connect-api";

/** The address of this page is a key: other sites must not see it, and search engines must not list it. */
function usePrivatePage() {
  useEffect(() => {
    const tags = [["referrer", "no-referrer"], ["robots", "noindex, nofollow"]].map(([name, content]) => {
      const m = document.createElement("meta");
      m.name = name;
      m.content = content;
      document.head.appendChild(m);
      return m;
    });
    return () => tags.forEach((m) => m.remove());
  }, []);
}

const gone = (e: unknown) => isApiError(e) && (e.status === 404 || e.status === 410 || e.status === 400);

/** `/track/:token`: how a request for internet is going, and paying for it. No sign-in. */
export default function TrackPage() {
  usePrivatePage();
  const { token = "" } = useParams();
  return <Track key={token} token={token} />;
}

function Track({ token }: { token: string }) {
  const isp = useIsp();
  const qc = useQueryClient();
  const justSent = !!(useLocation().state as { justSent?: boolean } | null)?.justSent;
  const q = useQuery({
    queryKey: ["connect-track", token],
    queryFn: () => connectApi.track(token),
    // Asks again by itself while the page is on screen; a hidden page waits until it is looked at.
    refetchInterval: (s) => (gone(s.state.error) ? false : pollEvery(s.state.data)),
    refetchOnWindowFocus: (s) => (gone(s.state.error) ? false : "always"),
    staleTime: 0,
    networkMode: "always",
  });
  const { refetch } = q;
  const refresh = useCallback(async () => {
    const r = await refetch();
    return r.isError ? undefined : r.data;
  }, [refetch]);
  const onLatest = useCallback(
    async (latest: NonNullable<TrackPayment["latest"]>) => {
      // An answer asked for before the payment started would hide it again.
      await qc.cancelQueries({ queryKey: ["connect-track", token] });
      qc.setQueryData<Tracking>(["connect-track", token], (old) => (old?.payment ? { ...old, payment: { ...old.payment, latest } } : old));
    },
    [qc, token],
  );

  if (gone(q.error)) {
    return (
      <ConnectShell>
        <Notice title="This link does not work any more">
          <p>It may be old or not complete. If you asked for internet and want to know how it is going, call us.</p>
          <CallButton phone={isp.supportPhone} name={isp.name} />
        </Notice>
      </ConnectShell>
    );
  }
  if (!q.data) {
    return (
      <ConnectShell>
        {q.error ? (
          <Notice title="This page did not load">
            <p>{errorMessage(q.error)}</p>
            <Button size="lg" onClick={() => void refetch()} disabled={q.isFetching}>
              {q.isFetching && <Loader2 className="animate-spin" aria-hidden />} Try again
            </Button>
            <CallButton phone={isp.supportPhone} name={isp.name} />
          </Notice>
        ) : (
          <LoadingBlocks />
        )}
      </ConnectShell>
    );
  }
  return (
    <ConnectShell>
      <TrackView t={q.data} token={token} justSent={justSent} stale={!!q.error} refresh={refresh} onLatest={onLatest} />
    </ConnectShell>
  );
}

/** What is happening now, in one line, and what comes next. */
function headline(t: Tracking): { title: string; text: string } {
  const call = `The team will call you on ${t.phoneMasked}`;
  switch (t.status) {
    case "new":
      return { title: `Thank you, ${t.firstName}`, text: `We have your request. ${call}.` };
    case "contacted":
      return { title: `Hello ${t.firstName}, we are planning your visit`, text: `${call} to agree on a day.` };
    case "booked":
      if (t.payment) return { title: "Your visit is booked", text: "Please pay before the visit." };
      return { title: "Your visit is booked", text: `If you need to change the day, call ${t.ispName}.` };
    case "installed":
      return t.payment
        ? { title: "Your internet is installed", text: "Pay to switch it on." }
        : { title: "Thank you, we have your payment", text: "We are switching on your internet. This page changes when it is ready." };
    case "connected":
      return { title: "You are connected", text: `Welcome to ${t.ispName}, ${t.firstName}.${t.planName ? ` Your ${t.planName} package is on.` : ""}` };
    case "no_coverage":
      return { title: "We do not reach your area yet", text: t.closeReason || `We can't connect your place right now. If you have a question, call ${t.ispName}.` };
    default:
      return { title: "This request is closed", text: t.closeReason || `If you still want internet from ${t.ispName}, call us.` };
  }
}

function TrackView({ t, token, justSent, stale, refresh, onLatest }: {
  t: Tracking;
  token: string;
  justSent: boolean;
  stale: boolean;
  refresh: () => Promise<Tracking | undefined>;
  onLatest: (latest: NonNullable<TrackPayment["latest"]>) => Promise<void>;
}) {
  const h = headline(t);
  const closed = t.status === "cancelled" || t.status === "no_coverage";
  const steps = closed ? t.steps.filter((s) => s.state === "done") : t.steps;
  return (
    <>
      <div className="space-y-2">
        <div aria-live="polite" className="space-y-2">
          {t.status === "connected" && <CheckCircle2 className="h-10 w-10 text-success" aria-hidden />}
          <h1 className="text-2xl font-semibold tracking-tight">{h.title}</h1>
          <p className="text-base text-muted-foreground">{h.text}</p>
        </div>
        <p className="text-sm">
          Your reference: <span className="code-id font-mono font-semibold">{t.ref}</span>
        </p>
        {stale && <p className="text-sm text-warning">We can't update this page right now. Check your connection.</p>}
      </div>

      {justSent && t.status === "new" && <KeepLink />}
      {t.payment && !closed && <PayCard token={token} t={{ ...t, payment: t.payment }} refresh={refresh} onLatest={onLatest} />}
      {t.status === "connected" && <Connected t={t} token={token} />}
      {t.visit && t.status === "booked" && <VisitCard visit={t.visit} />}
      {steps.length > 0 && <TrackSteps steps={steps} />}
      <CallButton phone={t.supportPhone} name={t.ispName} />
    </>
  );
}

/** Nothing else leads back here, so offer the address while it is on screen. */
function KeepLink() {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex items-center justify-between gap-3 rounded-xl border border-border bg-card p-4">
      <p className="text-sm">Keep this link to see how your request is going. It is private, so do not share it.</p>
      <Button
        variant="outline"
        size="lg"
        className="shrink-0"
        onClick={() => void copyText(window.location.href).then(() => setCopied(true), () => undefined)}
      >
        {copied ? "Copied" : "Copy link"}
      </Button>
    </div>
  );
}

function Connected({ t, token }: { t: Tracking; token: string }) {
  const login = ownPath(t.loginUrl);
  const link = useMutation({ mutationFn: () => connectApi.sendLoginLink(token), networkMode: "always" });
  return (
    <section className="space-y-3 rounded-xl border border-border bg-card p-5 shadow-xs">
      <p>We sent an SMS with a link to set your password. After that you can log in to see your package and pay next time.</p>
      {login && (
        <Button asChild size="xl" className="w-full">
          <a href={`${login}${login.includes("?") ? "" : tenantQuery()}`}>Log in</a>
        </Button>
      )}
      {link.isSuccess ? (
        <p role="status" className="text-sm font-medium">We sent a new link by SMS to {t.phoneMasked}.</p>
      ) : (
        <Button variant="outline" size="lg" className="w-full" disabled={link.isPending} onClick={() => link.mutate()}>
          {link.isPending && <Loader2 className="animate-spin" aria-hidden />}
          {link.isPending ? "Sending…" : "Send my login link again"}
        </Button>
      )}
      {link.error && (
        <p role="alert" className="text-sm text-danger">
          {isApiError(link.error) && link.error.status === 429 ? "You have asked for the link a few times already. Wait an hour, or call us." : errorMessage(link.error)}
        </p>
      )}
    </section>
  );
}
