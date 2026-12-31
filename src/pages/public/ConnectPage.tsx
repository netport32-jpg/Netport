import { useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { useQuery } from "@tanstack/react-query";
import { ConnectForm } from "@/components/connect/ConnectForm";
import { CallButton, ConnectShell, LoadingBlocks, Notice } from "@/components/connect/ConnectShell";
import { useIsp } from "@/components/connect/use-isp";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { errorMessage, isApiError, listPublicPlans } from "@/lib/api";
import { connectApi, tenantQuery, trackHref, type ConnectResult } from "@/lib/connect-api";
import { lookupReferral } from "@/lib/portal-api";

const once = { staleTime: 5 * 60_000, networkMode: "always" as const };

/** `/join/:code` from a friend's invite, and `/connect` from the ISP's own website: the same request for internet. */
export default function ConnectPage() {
  const { code = "" } = useParams();
  const navigate = useNavigate();
  const isp = useIsp();
  const [inviteRefused, setInviteRefused] = useState(false);
  const [formOff, setFormOff] = useState(false);
  const [alreadyOpen, setAlreadyOpen] = useState<string | null>(null);

  const info = useQuery({ queryKey: ["connect-info"], queryFn: connectApi.info, enabled: isp.found, ...once });
  const invite = useQuery({
    queryKey: ["connect-invite", code],
    enabled: isp.found && !!code,
    ...once,
    queryFn: () =>
      lookupReferral(code).catch((e) => {
        // A code that can't be a code is the same as one that isn't there.
        if (isApiError(e) && [400, 404, 422].includes(e.status)) return { valid: false } as Awaited<ReturnType<typeof lookupReferral>>;
        throw e;
      }),
  });
  const plans = useQuery({ queryKey: ["connect-plans"], queryFn: listPublicPlans, enabled: isp.found, ...once });

  const name = isp.name || info.data?.ispName || "your internet provider";
  const phone = info.data?.supportPhone || isp.supportPhone;
  const invited = !!code && !!invite.data?.valid && !inviteRefused;
  const failed = (code && invite.error) || (!invited && info.error);

  const done = (r: ConnectResult) => {
    if (r.outcome === "already_open") {
      setAlreadyOpen(r.phoneMasked);
      window.scrollTo?.(0, 0);
      return;
    }
    navigate(trackHref(r.token), { replace: true, state: { justSent: true } });
  };

  if (!isp.isLoading && !isp.found) {
    return (
      <ConnectShell>
        <Notice title="Open the link from your internet provider">
          <p>We could not tell which provider this link is for. Ask the person who sent it for the full link, or check your connection and try again.</p>
          <Button size="lg" onClick={() => window.location.reload()}>Try again</Button>
        </Notice>
      </ConnectShell>
    );
  }
  if (isp.isLoading || (code ? invite.isPending : false) || (!invited && info.isPending)) {
    return <ConnectShell><LoadingBlocks /></ConnectShell>;
  }
  if (alreadyOpen) {
    return (
      <ConnectShell>
        <Notice title="We already have a request for this number">
          <p>
            We sent the link to follow it by SMS to <span className="num font-semibold text-foreground">{alreadyOpen}</span>. Open that SMS to see your progress.
          </p>
          <p>If the SMS does not come in a few minutes, call us.</p>
          <CallButton phone={phone} name={name} />
        </Notice>
      </ConnectShell>
    );
  }
  if (failed) {
    return (
      <ConnectShell>
        <Notice title="This page did not load">
          <p>{errorMessage(failed)}</p>
          <Button
            size="lg"
            onClick={() => {
              if (invite.error) void invite.refetch();
              if (info.error) void info.refetch();
            }}
          >
            Try again
          </Button>
          <CallButton phone={phone} name={name} />
        </Notice>
      </ConnectShell>
    );
  }
  if (!invited && (formOff || !info.data?.enabled)) {
    return (
      <ConnectShell>
        <Notice title={code ? "This invite no longer works" : "Call us to get connected"}>
          <p>{code ? `Ask your friend for a new link, or call ${name} to get connected.` : `${name} is not taking requests on this page right now.`}</p>
          <CallButton phone={phone} name={name} />
        </Notice>
      </ConnectShell>
    );
  }

  const friend = invited ? invite.data?.referrerFirstName?.trim() : "";
  const reward = invited ? invite.data?.rewardDescription?.trim() : "";
  return (
    <ConnectShell>
      <div className="space-y-2">
        {invited && <p className="text-base font-medium">{friend || "A friend"} invited you</p>}
        <h1 className="text-2xl font-semibold tracking-tight">Get internet from {name}</h1>
        <p className="text-base text-muted-foreground">Send your details. The team will call you, check that we reach your place and agree on a day to visit.</p>
        {reward && <p className="text-sm text-muted-foreground">{friend || "Your friend"} gets a reward after you join and pay: {reward}.</p>}
      </div>
      {code && !invited && (
        <Alert variant="warning">
          <AlertDescription>This invite does not work any more. You can still send your request without it.</AlertDescription>
        </Alert>
      )}
      <ConnectForm
        code={invited ? code : undefined}
        // Hotspot packages are Wi-Fi vouchers, not a line to a home.
        plans={(plans.data ?? []).filter((p) => p.kind !== "hotspot")}
        plansLoading={plans.isPending}
        ispName={name}
        onDone={done}
        onInviteRefused={() => {
          setInviteRefused(true);
          window.scrollTo?.(0, 0);
        }}
        onFormOff={() => setFormOff(true)}
      />
      <p className="text-center text-sm text-muted-foreground">
        Already a customer?{" "}
        <a href={`/auth/login${tenantQuery()}`} className="inline-flex min-h-11 items-center font-medium text-foreground underline">Log in</a>
      </p>
    </ConnectShell>
  );
}
