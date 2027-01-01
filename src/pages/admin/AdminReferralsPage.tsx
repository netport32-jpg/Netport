import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Gift, Trophy, Users, DollarSign, Award } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { Skeleton } from "@/components/ui/skeleton";
import { Money } from "@/components/ui/money";
import { StatusBadge, type StatusTone } from "@/components/ui/status-badge";
import { EmptyState } from "@/components/ui/empty-state";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { StatCard } from "@/components/admin/StatCard";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { advancedApi } from "@/lib/advanced-api";
import { opsApi, type ReferralDto, type ReferralProgramDto, type ReferralRewardType } from "@/lib/ops-api";
import { errorMessage } from "@/lib/api";
import { relativeTime } from "@/lib/format";
import { toast } from "@/hooks/use-toast";
import { Fragment, useState, useEffect } from "react";
import { Link } from "react-router-dom";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { REQUEST_STATUS, showPhone } from "@/lib/connection-requests-api";

const REWARD_LABELS: Record<ReferralRewardType, string> = {
  discount: "% discount",
  free_days: "free days",
  credit: "KES credit",
  voucher: "voucher",
};

/** Left a name or number but isn't a customer yet: a real person the team should call. */
const isWaitingFriend = (r: ReferralDto) => !r.refereeCustomerId && !!(r.refereeName || r.refereePhone);

const day = (iso: string) => new Date(iso).toLocaleDateString("en-KE", { day: "numeric", month: "short", year: "numeric", timeZone: "Africa/Nairobi" });

const CANCELLED_WHY = {
  payment_reversed: "the friend's payment was returned",
  payment_moved: "the payment belonged to another customer",
  friend_left: "the friend is no longer a customer",
  referrer_left: "the customer who invited them left",
} as const;

function referralBadge(r: ReferralDto): { label: string; tone: StatusTone } {
  if (r.reward?.state === "waiting" && r.reward.waitingUntil) return { label: `Waiting until ${day(r.reward.waitingUntil)}`, tone: "warning" };
  if (r.reward?.state === "cancelled") return { label: "Reward cancelled", tone: "neutral" };
  switch (r.status) {
    case "rewarded":
      return { label: "Rewarded", tone: "success" };
    case "qualified":
      return { label: "Friend paid", tone: "success" };
    case "rejected":
      return { label: "Rejected", tone: "danger" };
    case "expired":
      return { label: "Expired", tone: "neutral" };
    default:
      if (r.refereeCustomerId) return { label: "Not paid yet", tone: "warning" };
      return isWaitingFriend(r) ? { label: "Wants to be connected", tone: "warning" } : { label: "Link shared", tone: "neutral" };
  }
}

export default function AdminReferralsPage() {
  const { can } = useAdminPermissions();
  const qc = useQueryClient();
  const { data: program, isLoading, error } = useQuery({
    queryKey: ["ops", "ref-program"],
    queryFn: () => opsApi.getReferralProgram(),
  });
  const { data: kpis } = useQuery({ queryKey: ["ops", "ref-kpis"], queryFn: () => opsApi.referralKpis() });
  const { data: refs } = useQuery({ queryKey: ["ops", "ref-list"], queryFn: () => opsApi.listReferrals() });

  const [draft, setDraft] = useState<ReferralProgramDto | null>(null);
  useEffect(() => {
    if (program) setDraft(program);
  }, [program]);

  const vouchers = useQuery({
    queryKey: ["ops", "ref-vouchers"],
    queryFn: () => advancedApi.listVouchers({}),
    enabled: draft?.rewardType === "voucher",
  });

  const update = useMutation({
    mutationFn: (p: ReferralProgramDto) => {
      const v = Number(p.rewardValue) || 0;
      if (p.rewardType === "discount" && (v < 1 || v > 100)) {
        throw new Error("Discount must be between 1 and 100%");
      }
      if (p.rewardType === "free_days" && (v < 1 || v > 365)) {
        throw new Error("Free days must be between 1 and 365");
      }
      if (p.rewardType === "credit" && v < 1) {
        throw new Error("Enter the credit amount in KES before activating");
      }
      if (p.rewardType === "voucher" && !p.linkedVoucherId) {
        throw new Error("Choose the voucher to reward referrers with");
      }
      return opsApi.updateReferralProgram({
        name: p.name,
        isActive: p.isActive,
        rewardType: p.rewardType,
        rewardValue: v,
        linkedVoucherId: p.linkedVoucherId,
        minQualifyingPlanIds: p.minQualifyingPlanIds,
        maxReferralsPerMonth: p.maxReferralsPerMonth,
        qualifyingPaymentCount: p.qualifyingPaymentCount,
        referrerMinDays: p.referrerMinDays ?? 0,
        startsAt: p.startsAt,
        endsAt: p.endsAt,
      });
    },
    onSuccess: () => {
      toast({ title: "Program updated" });
      qc.invalidateQueries({ queryKey: ["ops", "ref-program"] });
      qc.invalidateQueries({ queryKey: ["ops", "ref-kpis"] });
      qc.invalidateQueries({ queryKey: ["ops", "ref-list"] });
    },
    onError: (e) => toast({ title: "Couldn't save", description: errorMessage(e), variant: "destructive" }),
  });

  if (isLoading || !draft) {
    return error ? (
      <EmptyState
        icon={Gift}
        title="Referral program unavailable"
        description={errorMessage(error)}
        variant="page"
      />
    ) : (
      <Skeleton className="h-64 rounded-xl" />
    );
  }

  return (
    <div className="space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Referral rewards</h1>
        <p className="text-sm text-muted-foreground">Reward active customers for bringing friends. Only the customer who invites gets the reward.</p>
      </header>

      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <StatCard label="Total referrals" value={kpis?.totalReferrals ?? 0} icon={Users} />
        <StatCard label="Conversion rate" value={`${kpis?.conversionRate ?? 0}%`} icon={Trophy} accent="success" />
        <StatCard
          label="Revenue"
          value={<Money amount={kpis?.revenueFromReferrals ?? 0} />}
          icon={DollarSign}
          accent="primary"
        />
        <StatCard
          label="Reward cost"
          value={<Money amount={kpis?.rewardCost ?? 0} />}
          icon={Gift}
          accent="warning"
        />
      </div>

      {!!kpis?.rewardsOwed && (
        <Alert variant="warning">
          <AlertTitle>
            {kpis.rewardsOwed === 1 ? "1 reward was earned but not given" : `${kpis.rewardsOwed} rewards were earned but not given`}
          </AlertTitle>
          <AlertDescription>Nothing is given for these automatically. The customers see them as "Not given yet".</AlertDescription>
        </Alert>
      )}

      {!!kpis?.rewardsToRecover && (
        <Alert variant="warning">
          <AlertTitle>
            <Money amount={kpis.rewardsToRecover} /> to recover
          </AlertTitle>
          <AlertDescription>
            These rewards were already used when the friend's payment was returned. NetPort does not collect this and never stops anyone's internet for it. See the list below and agree with the customer.
          </AlertDescription>
        </Alert>
      )}

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold">Program configuration</h2>
            <p className="text-sm text-muted-foreground">Tune rewards, eligibility, and fraud rules.</p>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="active" className="text-sm">
              Active
            </Label>
            <Switch
              id="active"
              checked={draft.isActive}
              onCheckedChange={(v) => setDraft({ ...draft, isActive: v })}
            />
          </div>
        </div>

        <div className="mt-5 grid gap-4 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label>Program name</Label>
            <Input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
          </div>
          <div className="space-y-1.5">
            <Label>Reward type</Label>
            <Select
              value={draft.rewardType}
              onValueChange={(v) => setDraft({ ...draft, rewardType: v as ReferralRewardType })}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="discount">Discount on next renewal (%)</SelectItem>
                <SelectItem value="free_days">Free days</SelectItem>
                <SelectItem value="credit">Account credit (KES)</SelectItem>
                <SelectItem value="voucher">Voucher</SelectItem>
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-1.5">
            {draft.rewardType === "voucher" ? (
              <>
                <Label htmlFor="ref-voucher">Voucher to copy</Label>
                <Select value={draft.linkedVoucherId ?? undefined} onValueChange={(v) => setDraft({ ...draft, linkedVoucherId: v })}>
                  <SelectTrigger id="ref-voucher">
                    <SelectValue placeholder={vouchers.isLoading ? "Loading…" : "Choose a voucher"} />
                  </SelectTrigger>
                  <SelectContent>
                    {(vouchers.data ?? []).map((v) => (
                      <SelectItem key={v.id} value={v.id}>
                        {v.code}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground">
                  {vouchers.isError
                    ? errorMessage(vouchers.error)
                    : vouchers.data?.length === 0
                      ? "Create a voucher first, then choose it here."
                      : "Each referrer gets their own code with the same discount. It works once, for a year."}
                </p>
              </>
            ) : (
              <>
                <Label htmlFor="ref-value">Reward value ({REWARD_LABELS[draft.rewardType]})</Label>
                <Input
                  id="ref-value"
                  type="number"
                  value={draft.rewardValue}
                  onChange={(e) => setDraft({ ...draft, rewardValue: Number(e.target.value) })}
                />
              </>
            )}
          </div>
          <div className="space-y-1.5">
            <Label>Max referrals per month</Label>
            <Input
              type="number"
              value={draft.maxReferralsPerMonth}
              onChange={(e) => setDraft({ ...draft, maxReferralsPerMonth: Number(e.target.value) })}
            />
          </div>
          <div className="space-y-1.5">
            <Label>Qualifying payments before reward</Label>
            <Input
              type="number"
              min={1}
              max={5}
              value={draft.qualifyingPaymentCount}
              onChange={(e) => setDraft({ ...draft, qualifyingPaymentCount: Number(e.target.value) })}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="ref-wait">Days as a customer before inviting friends</Label>
            <Input
              id="ref-wait"
              type="number"
              min={0}
              max={365}
              value={draft.referrerMinDays ?? 0}
              onChange={(e) => setDraft({ ...draft, referrerMinDays: Math.max(0, Math.min(365, Number(e.target.value) || 0)) })}
            />
            <p className="text-xs text-muted-foreground">0 lets customers invite straight away. Rewards are given 14 days after the friend's first full payment, if that payment was not returned.</p>
          </div>
          <div className="space-y-1.5">
            <Label>Program ends (optional)</Label>
            <Input
              type="date"
              value={draft.endsAt ? draft.endsAt.slice(0, 10) : ""}
              onChange={(e) =>
                setDraft({
                  ...draft,
                  endsAt: e.target.value ? new Date(`${e.target.value}T23:59:59`).toISOString() : null,
                })
              }
            />
          </div>
        </div>
        <div className="mt-5 flex justify-end gap-2">
          <Button variant="ghost" onClick={() => program && setDraft(program)}>
            Reset
          </Button>
          <Button onClick={() => update.mutate(draft)} disabled={update.isPending}>
            {update.isPending ? "Saving…" : "Save program"}
          </Button>
        </div>
      </section>

      <section className="rounded-xl border border-border bg-card p-5 shadow-xs">
        <h2 className="text-lg font-semibold">Top referrers</h2>
        <ul className="mt-4 space-y-2">
          {(kpis?.topReferrers ?? []).length === 0 ? (
            <li className="py-6 text-center text-sm text-muted-foreground">No referrers yet.</li>
          ) : (
            kpis!.topReferrers.map((r, i) => (
              <li key={r.customerId} className="flex items-center gap-3 rounded-lg bg-surface-sunken p-3">
                <div className="grid h-9 w-9 place-items-center rounded-full bg-primary text-xs font-bold text-primary-foreground">
                  #{i + 1}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-semibold">{r.name}</p>
                  <p className="text-xs text-muted-foreground">
                    {r.count} referrals · <Money amount={r.revenue} className="text-xs" /> revenue
                  </p>
                </div>
                <Award className="h-5 w-5 text-warning" />
              </li>
            ))
          )}
        </ul>
      </section>

      <section className="rounded-xl border border-border bg-card shadow-xs">
        <div className="border-b border-border px-5 py-4">
          <h2 className="text-lg font-semibold">Recent referrals</h2>
        </div>
        <ul className="divide-y divide-border">
          {(refs ?? []).slice(0, 12).map((r) => (
            <li key={r.id} className="flex items-center justify-between gap-3 p-4">
              <div className="min-w-0">
                <p className="text-sm font-semibold">
                  {r.referrerName} <span className="text-muted-foreground">→</span>{" "}
                  {r.refereeName ?? (isWaitingFriend(r) ? "Name not given" : "nobody has used this link yet")}
                </p>
                {(r.request || isWaitingFriend(r)) && (
                  <p className="text-sm text-muted-foreground">
                    {[
                      r.refereePhone && <span className="num">{showPhone(r.refereePhone)}</span>,
                      r.request && can("customers.view") && (
                        <Link to={`/admin/requests?id=${r.request.id}`} className="font-medium text-primary hover:underline">
                          {r.request.ref}
                        </Link>
                      ),
                      r.request && <span>{REQUEST_STATUS[r.request.status]?.label}</span>,
                    ]
                      .filter(Boolean)
                      .map((part, i) => <Fragment key={i}>{i > 0 && " · "}{part}</Fragment>)}
                  </p>
                )}
                {r.reward && (
                  <p className="text-sm text-muted-foreground">
                    {r.reward.description}
                    {r.reward.reason && ` · cancelled: ${CANCELLED_WHY[r.reward.reason]}`}
                    {r.reward.toRecover > 0 && (
                      <span className="font-medium text-warning"> · to recover <Money amount={r.reward.toRecover} /></span>
                    )}
                  </p>
                )}
                <p className="font-mono text-xs text-muted-foreground">
                  {r.code} · created {relativeTime(r.createdAt)}
                </p>
              </div>
              <StatusBadge status={r.status} {...referralBadge(r)} />
            </li>
          ))}
          {!refs?.length && (
            <li className="p-0">
              <EmptyState
                icon={Gift}
                title="No referrals yet"
                description="Share the program in the subscriber portal once it's active."
              />
            </li>
          )}
        </ul>
      </section>
    </div>
  );
}
