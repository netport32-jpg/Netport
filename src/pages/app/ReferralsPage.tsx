import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Copy, Check, Gift, Users, Trophy, Share2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Skeleton } from "@/components/ui/skeleton";
import { StatusBadge } from "@/components/ui/status-badge";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { EmptyState } from "@/components/ui/empty-state";
import { Money } from "@/components/ui/money";
import { useAuth } from "@/stores/auth";
import { useBranding } from "@/hooks/use-branding";
import { errorMessage, isApiError } from "@/lib/api";
import { getMyReferralCode, listMyReferralRewards, listMyReferrals, type MyReferralReward } from "@/lib/portal-api";
import { copyText, formatAppDate } from "@/components/customer/helpers";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";

export default function ReferralsPage() {
  const session = useAuth((s) => s.session);
  const { branding, flag } = useBranding();
  const isActive = session?.user.status === "active";
  const [copied, setCopied] = useState(false);
  const referralsEnabled = flag("referrals");

  const {
    data: code,
    isLoading: codeLoading,
    error: codeError,
  } = useQuery({
    queryKey: ["my-ref-code"],
    queryFn: getMyReferralCode,
    enabled: !!session && isActive && referralsEnabled,
    retry: (count, err) => {
      if (
        isApiError(err) &&
        (err.code === "REFERRALS_INACTIVE" ||
          err.code === "REFERRER_TOO_NEW" ||
          err.code === "REFERRER_INACTIVE" ||
          err.status === 422)
      ) {
        return false;
      }
      return count < 2;
    },
  });

  const { data: refsPage } = useQuery({
    queryKey: ["my-refs"],
    queryFn: listMyReferrals,
    enabled: !!session && isActive && referralsEnabled && !!code,
  });

  const { data: rewardsPage } = useQuery({
    queryKey: ["my-rewards"],
    queryFn: listMyReferralRewards,
    enabled: !!session && isActive && referralsEnabled && !!code,
  });

  const refs = refsPage?.data ?? [];
  const rewards = rewardsPage?.data ?? [];
  const inactiveProgram = isApiError(codeError) && codeError.code === "REFERRALS_INACTIVE";
  const referrerBlocked =
    isApiError(codeError) &&
    (codeError.code === "REFERRER_TOO_NEW" || codeError.code === "REFERRER_INACTIVE");

  const handleCopy = async () => {
    if (!code) return;
    await copyText(code.shareUrl);
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
    toast({ title: "Link copied" });
  };

  const handleShare = async () => {
    if (!code) return;
    const isp = branding?.appName ?? "our internet";
    const text = `Get internet from ${isp}. Use my invite:`;
    if (navigator.share) {
      try {
        await navigator.share({ title: `Join ${isp}`, text, url: code.shareUrl });
      } catch {
        /* cancelled */
      }
    } else {
      await handleCopy();
    }
  };

  const qualified = refs.filter((r) => r.status === "qualified" || r.status === "rewarded").length;
  const earned = rewards.filter((r) => r.givenAt).length;

  if (!referralsEnabled || inactiveProgram) {
    return (
      <div className="space-y-4">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Refer a friend</h1>
        </header>
        <EmptyState
          variant="page"
          icon={Gift}
          title="Referrals aren't running"
          description="Your ISP isn't offering referral rewards right now. Check back later or ask support."
        />
      </div>
    );
  }

  if (!isActive || referrerBlocked) {
    return (
      <div className="space-y-4">
        <header>
          <h1 className="text-2xl font-semibold tracking-tight">Refer a friend</h1>
        </header>
        <Alert variant="warning">
          <AlertTitle>
            {isApiError(codeError) && codeError.code === "REFERRER_TOO_NEW"
              ? "Almost there"
              : "Your account isn't active"}
          </AlertTitle>
          <AlertDescription>
            {isApiError(codeError) && (codeError.code === "REFERRER_TOO_NEW" || codeError.code === "REFERRER_INACTIVE")
              ? errorMessage(codeError, "You can't invite friends with this account yet.")
              : "Only active subscribers can refer friends. Renew your plan to unlock referral rewards."}
          </AlertDescription>
        </Alert>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Refer a friend</h1>
        <p className="text-base text-muted-foreground">
          {code ? `Your reward for each friend who joins and pays: ${code.rewardDescription}. You get it 14 days after their first full payment.` : "Share your link with friends who want internet."}
        </p>
      </header>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="grid h-10 w-10 place-items-center rounded-lg bg-signal-soft text-foreground">
            <Gift className="h-5 w-5" />
          </div>
          <p className="eyebrow text-muted-foreground">Your code</p>
        </div>
        {codeLoading ? (
          <Skeleton className="mt-3 h-12 w-40" />
        ) : codeError && !inactiveProgram ? (
          <Alert variant="destructive" className="mt-3">
            <AlertDescription>{errorMessage(codeError, "Couldn't load your referral code.")}</AlertDescription>
          </Alert>
        ) : code ? (
          <>
            <p className="mt-2 font-mono text-3xl font-bold tracking-tight num">{code.code}</p>
            <div className="mt-4 flex gap-2">
              <Input readOnly value={code.shareUrl} className="h-12 text-sm" />
              <Button onClick={handleCopy} size="lg" variant="outline" className="shrink-0" aria-label="Copy link">
                {copied ? <Check className="h-4 w-4 text-success" /> : <Copy className="h-4 w-4" />}
              </Button>
              <Button onClick={handleShare} size="lg" className="shrink-0" aria-label="Share">
                <Share2 className="h-4 w-4" />
              </Button>
            </div>
            <p className="mt-3 text-sm text-muted-foreground">
              You can send the same link to many friends. They open it, pick a package and leave their number, then our team calls them.
            </p>
          </>
        ) : null}
      </section>

      <section className="grid grid-cols-3 gap-3">
        <Stat icon={Users} label="Invited" value={refs.length} />
        <Stat icon={Trophy} label="Qualified" value={qualified} />
        <Stat icon={Gift} label="Rewards" value={earned} />
      </section>

      <section className="rounded-xl border border-border bg-card shadow-xs">
        <div className="border-b border-border px-5 py-4">
          <h2 className="text-lg font-semibold">My referrals</h2>
        </div>
        {!refs.length ? (
          <EmptyState
            icon={Users}
            title="No referrals yet"
            description="Share your link. You get the reward 14 days after a friend's first full payment. Your own plan must be active then, and there is a monthly limit."
            className="m-4 border-0"
          />
        ) : (
          <ul className="divide-y divide-border">
            {refs.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 p-4">
                <div className="min-w-0">
                  <p className="truncate text-sm font-semibold">{r.refereeName ?? "Pending invite"}</p>
                  <p className="text-xs text-muted-foreground">
                    Code <span className="font-mono">{r.code}</span> · {relativeTime(r.createdAt)}
                  </p>
                </div>
                <StatusBadge
                  status={
                    r.reward?.state === "waiting" ? "pending" :
                    r.status === "rewarded" ? "success" :
                    r.status === "qualified" ? "active" :
                    r.status === "signed_up" ? "pending" : "expired"
                  }
                  label={r.reward?.state === "waiting" && r.reward.waitingUntil ? `Waiting until ${formatAppDate(r.reward.waitingUntil)}` : r.reward?.state === "cancelled" ? "Reward cancelled" : r.status.replace(/_/g, " ")}
                />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="rounded-xl border border-border bg-card shadow-xs">
        <div className="border-b border-border px-5 py-4">
          <h2 className="text-lg font-semibold">My rewards</h2>
        </div>
        {!rewards.length ? (
          <p className="p-8 text-center text-sm text-muted-foreground">No rewards earned yet.</p>
        ) : (
          <ul className="divide-y divide-border">
            {rewards.map((r) => (
              <li key={r.id} className="flex items-center justify-between gap-3 p-4">
                <div>
                  <p className="text-sm font-semibold">{r.rewardDescription}</p>
                  {r.rewardType === "credit" && (
                    <Money amount={r.rewardValue} className="text-xs text-muted-foreground" />
                  )}
                  {r.voucherCode && r.status !== "consumed" && (
                    <p className="text-xs text-muted-foreground">
                      Use code <span className="font-mono font-semibold text-foreground">{r.voucherCode}</span> when you renew
                      {r.expiresAt && `, before ${new Date(r.expiresAt).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric" })}`}
                    </p>
                  )}
                  <p className="text-xs text-muted-foreground">{relativeTime(r.createdAt)}</p>
                </div>
                <RewardBadge reward={r} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function RewardBadge({ reward: r }: { reward: MyReferralReward }) {
  if (r.status === "expired" || r.status === "revoked") return <StatusBadge status="expired" label={r.status === "expired" ? "Expired" : "Cancelled"} />;
  if (r.state === "waiting" && r.waitingUntil) return <StatusBadge status="pending" label={`Waiting until ${formatAppDate(r.waitingUntil)}`} />;
  if (!r.givenAt) return <StatusBadge status="pending" label="Not given yet" />;
  if (!r.voucherCode) return <StatusBadge status="success" label="Given" />;
  return r.status === "consumed" ? <StatusBadge status="success" label="Used" /> : <StatusBadge status="active" label="Ready to use" />;
}

function Stat({ icon: Icon, label, value }: { icon: typeof Users; label: string; value: number }) {
  return (
    <div className="rounded-xl border border-border bg-card p-4 shadow-xs">
      <Icon className="h-5 w-5 text-primary" aria-hidden />
      <p className="mt-2 text-2xl font-bold num">{value}</p>
      <p className="text-xs text-muted-foreground">{label}</p>
    </div>
  );
}
