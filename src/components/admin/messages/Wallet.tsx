import { GuideLink } from "@/components/admin/settings/SectionHeader";
import { useState } from "react";
import { Link } from "react-router-dom";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle, Info, Plus } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import { PayNetPort } from "@/components/admin/billing/PayNetPort";
import { useAdminPermissions } from "@/components/admin/useAdminPermissions";
import { adminApi, type SaasReceivingPublic } from "@/lib/admin-api";
import { errorMessage } from "@/lib/api";
import { kesText, MESSAGES_KEY, type SmsWalletDetail } from "@/lib/messages-api";
import { smsTopUp } from "@/lib/topup-bonus";
import { useAuth } from "@/stores/auth";
import { cn } from "@/lib/utils";
import { useSmsWallet } from "./useSmsWallet";

const QUICK = [500, 1000, 2500, 5000];

/** Type an amount, see what it gives, pay. The balance changes only when the payment is confirmed. */
export function SmsTopUp({ sms, receiving, onPaid }: { sms: SmsWalletDetail; receiving: SaasReceivingPublic; onPaid?: () => void }) {
  const qc = useQueryClient();
  const phone = useAuth((s) => s.session)?.user.phone?.replace(/^254/, "0") ?? "";
  const [amount, setAmount] = useState("1000");
  const kes = Math.floor(Number(amount) || 0);
  const valid = kes >= sms.minTopUpKes;
  const t = smsTopUp(kes, sms.priceKes);
  const owed = sms.balanceKes < 0 ? -sms.balanceKes : 0;
  return (
    <div>
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-44">
          <Label htmlFor="sms-amount">Amount (KES)</Label>
          <Input id="sms-amount" className="mt-1" type="number" inputMode="numeric" min={sms.minTopUpKes} value={amount} onChange={(e) => setAmount(e.target.value)} />
        </div>
        <div className="flex flex-wrap gap-2" role="group" aria-label="Quick amounts">
          {QUICK.map((q) => (
            <Button key={q} type="button" size="sm" variant={kes === q ? "default" : "outline"} aria-pressed={kes === q} onClick={() => setAmount(String(q))}>
              {q.toLocaleString("en-KE")}
            </Button>
          ))}
        </div>
      </div>
      <p className="mt-2 text-sm text-muted-foreground" aria-live="polite">
        {valid ? (
          <>
            <b className="text-foreground">{kesText(t.creditKes)}</b> is added to your balance
            {t.bonusKes > 0 ? ` (${kesText(t.bonusKes)} of it is a gift from NetPort, ${t.bonusPct}%)` : ""}: about {t.messages.toLocaleString("en-KE")} messages.
            {t.bonusKes === 0 && " Top up KES 1,000 or more for 3% extra, 5,000 for 6%, 10,000 for 10%."}
            {owed > 0 && ` ${kesText(owed)} of it covers sign-in codes sent while the balance was empty.`}
          </>
        ) : (
          `The smallest top-up is KES ${sms.minTopUpKes}.`
        )}
      </p>
      <div className="mt-4">
        <PayNetPort
          key={kes}
          amountKes={kes}
          receiving={receiving}
          accountHint="SMSCREDITS"
          defaultPhone={phone}
          disabled={!valid}
          checkout={() => adminApi.checkoutSmsCredits(kes)}
          stk={(p) => adminApi.stkSmsCredits({ amountKes: kes, phone: p })}
          claim={(provider, reference) => adminApi.claimSmsCredits({ amountKes: kes, provider, reference })}
          onPaid={() => {
            void qc.invalidateQueries({ queryKey: MESSAGES_KEY });
            void qc.invalidateQueries({ queryKey: ["admin", "messaging-credits"] });
            void qc.invalidateQueries({ queryKey: ["admin", "saas-billing"] });
            onPaid?.();
          }}
        />
      </div>
    </div>
  );
}

function Figure({ label, children, hint }: { label: string; children: React.ReactNode; hint?: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 text-lg font-semibold tabular-nums">{children}</dd>
      {hint && <dd className="text-xs text-muted-foreground">{hint}</dd>}
    </div>
  );
}

/** Money left for messages, what one costs, and the way to add more. */
export function WalletBar() {
  const { can } = useAdminPermissions();
  const q = useSmsWallet();
  const [open, setOpen] = useState(false);
  if (q.isLoading) return <Skeleton className="h-28 w-full rounded-xl" aria-label="Loading the message balance" />;
  if (q.isError || !q.data) return <EmptyState title="Could not load the message balance" description={errorMessage(q.error)} action={<Button onClick={() => q.refetch()}>Try again</Button>} />;
  const { sms, receiving } = q.data;
  return (
    <section aria-label="Message balance" className={cn("rounded-xl border bg-card p-4 shadow-xs sm:p-5", sms.lowBalance ? "border-warning/60" : "border-border")}>
      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
        <dl className="grid flex-1 grid-cols-2 gap-4 lg:grid-cols-4">
          <Figure label="Money left" hint={can("messages.wallet") ? <Link to="/admin/messages?tab=settings" className="underline underline-offset-4 hover:text-foreground">Change when we warn you</Link> : `Warning at ${kesText(sms.lowBalanceKes)}`}>
            <span className={sms.lowBalance ? "text-warning" : undefined}><Money amount={sms.balanceKes} decimals /></span>
          </Figure>
          <Figure label="That is about" hint="of up to 160 characters">{sms.messagesLeft.toLocaleString("en-KE")} messages</Figure>
          <Figure label="One message costs" hint="each 160 characters"><Money amount={sms.priceKes} decimals /></Figure>
          <Figure label="Used this month" hint={`${sms.sentThisMonth.toLocaleString("en-KE")} messages`}><Money amount={sms.usedThisMonthKes} decimals /></Figure>
        </dl>
        <Button onClick={() => setOpen(true)} className="w-full shrink-0 sm:w-auto"><Plus className="mr-1 h-4 w-4" aria-hidden /> Top up</Button>
      </div>
      {sms.lowBalance && (
        <p role="status" className={cn("mt-4 flex items-start gap-2 rounded-lg px-3 py-2 text-sm", sms.level === "urgent" || sms.level === "empty" ? "bg-danger-soft text-danger" : "bg-warning-soft text-warning")}>
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />
          {sms.level === "empty" || sms.balanceKes <= 0
            ? "Messages have stopped: your balance is used up. Sign-in codes still go out for a short while. Top up now."
            : sms.level === "urgent" ? "Urgent: your balance is almost used up. Top up now so messages do not stop." : "Your balance is running low. Top up so messages keep going out."}
        </p>
      )}
      {sms.ownGateways > 0 && <OwnGatewayNote fallback={sms.platformFallback} />}
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[90dvh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Top up your message balance</DialogTitle>
            <DialogDescription>The money is added as soon as the payment is confirmed.</DialogDescription>
          </DialogHeader>
          <SmsTopUp sms={sms} receiving={receiving} />
        </DialogContent>
      </Dialog>
    </section>
  );
}

export function OwnGatewayNote({ fallback }: { fallback: boolean }) {
  return (
    <p className="mt-4 flex items-start gap-2 rounded-lg bg-muted/50 px-3 py-2 text-sm">
      <Info className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
      {fallback
        ? "You send through your own SMS gateway. This balance is only used when your gateway fails, so a small amount is enough."
        : "You send through your own SMS gateway and never through NetPort, so you don't need this balance."}
    </p>
  );
}

/** Business settings, Messages: the same balance, with the way to the whole page. */
export function WalletCard() {
  const { can, canAny } = useAdminPermissions();
  // Whoever may change the settings may not always see the money.
  if (!canAny(["messages.wallet", "billing.manage"])) return null;
  return (
    <div className="space-y-2">
      <WalletBar />
      <GuideLink guide="balance" about="Message balance" className="mr-4" />
      {can("messages.view") && <Link to="/admin/messages" className="text-sm text-primary underline-offset-4 hover:underline">See sent messages and every charge</Link>}
    </div>
  );
}
