import { lazy, Suspense, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckCircle2, Loader2, MapPin, Truck } from "lucide-react";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Money } from "@/components/ui/money";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { LocationField, type Spot } from "@/components/connect/LocationField";
import { moveHeadline } from "@/components/customer/move-words";
import { toast } from "@/hooks/use-toast";
import { errorMessage, getMe, getPaymentStatus, initiatePayment, isApiError, newIdempotencyKey } from "@/lib/api";
import { isKenyanMobile, nairobiDate, showDay, showPhone } from "@/lib/connection-requests-api";
import { isOpenMove, MY_MOVE_KEY, myMoveApi, refundOf, refundWords, type MyMove } from "@/lib/moves-api";
import { windowText } from "@/lib/visit-times";
import { useAuth } from "@/stores/auth";

const MapPinField = lazy(() => import("@/components/customer/MapPinField"));

/** "I'm moving": ask, see the price, agree, follow the visit. */
export default function MovingPage() {
  const q = useQuery({ queryKey: MY_MOVE_KEY, queryFn: myMoveApi.get, refetchInterval: 30_000 });
  const [again, setAgain] = useState(false);
  const move = q.data?.move ?? null;
  return (
    <div className="mx-auto max-w-2xl space-y-5">
      <header>
        <h1 className="text-2xl font-semibold tracking-tight">Moving house</h1>
        <p className="text-base text-muted-foreground">Take your internet with you. It keeps working where you live now until we move it, and your paid days stay yours.</p>
      </header>
      {q.isLoading ? (
        <Skeleton className="h-80 rounded-xl" />
      ) : q.isError && !q.data ? (
        <section className="space-y-3 rounded-xl border border-border bg-card p-5">
          <p className="text-sm text-danger" role="alert">{errorMessage(q.error)}</p>
          <Button variant="outline" onClick={() => void q.refetch()}>Try again</Button>
        </section>
      ) : move && !(again && !isOpenMove(move)) ? (
        <MoveStatusView move={move} onAgain={() => setAgain(true)} />
      ) : (
        <AskForm onDone={() => setAgain(false)} />
      )}
    </div>
  );
}

function AskForm({ onDone }: { onDone: () => void }) {
  const qc = useQueryClient();
  const session = useAuth((s) => s.session);
  const me = useQuery({ queryKey: ["me"], queryFn: getMe });
  const [area, setArea] = useState("");
  const [address, setAddress] = useState("");
  const [day, setDay] = useState("");
  const [phone, setPhone] = useState(() => (session?.role === "subscriber" ? session.user.phone : ""));
  const [notes, setNotes] = useState("");
  const [spot, setSpot] = useState<Spot | null>(null);
  const [map, setMap] = useState(false);
  const [tried, setTried] = useState(false);
  const problems = {
    area: area.trim().length < 2 ? "Write the estate or building you are moving to." : null,
    day: !day ? "Choose the day you move." : day < nairobiDate() || day > nairobiDate(60) ? "Choose a day from today up to 60 days ahead." : null,
    phone: isKenyanMobile(phone) ? null : "Write a Kenyan mobile number, like 0712 345 678.",
  };
  const ok = !problems.area && !problems.day && !problems.phone;
  const ask = useMutation({
    mutationFn: () => myMoveApi.ask({ area: area.trim(), address: address.trim() || null, moveDate: day, phone: phone.trim(), notes: notes.trim() || null, ...(spot ?? {}) }),
    onSuccess: (r) => {
      qc.setQueryData(MY_MOVE_KEY, r);
      toast({ title: "Sent", description: "We'll check if we reach your new place and answer here." });
      onDone();
    },
  });
  const error = (k: keyof typeof problems) => tried && problems[k] && <p id={`move-${k}-error`} className="text-sm text-danger">{problems[k]}</p>;
  const aria = (k: keyof typeof problems) => ({ "aria-invalid": tried && !!problems[k], "aria-describedby": tried && problems[k] ? `move-${k}-error` : undefined });
  return (
    <form
      noValidate
      className="space-y-5 rounded-xl border border-border bg-card p-5 shadow-xs"
      onSubmit={(e) => {
        e.preventDefault();
        setTried(true);
        if (ok && !ask.isPending) ask.mutate();
      }}
    >
      <div className="space-y-1.5">
        <Label htmlFor="move-area">Estate or building you are moving to</Label>
        <Input id="move-area" className="h-12 text-base" maxLength={80} value={area} onChange={(e) => setArea(e.target.value)} placeholder="Kahawa West" {...aria("area")} />
        {error("area")}
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="move-address">House number and directions (optional)</Label>
        <Input id="move-address" className="h-12 text-base" maxLength={200} value={address} onChange={(e) => setAddress(e.target.value)} placeholder="House 12, blue gate after the shop" />
      </div>
      <fieldset className="space-y-3">
        <legend className="text-sm font-medium">Where is it on the map? (optional)</legend>
        <LocationField value={map ? null : spot} onChange={(s) => (setSpot(s), setMap(false))} />
        {map ? (
          <Suspense fallback={<Skeleton className="h-72 rounded-xl" />}>
            <MapPinField value={spot} start={me.data?.location ? { lat: me.data.location.latitude, lng: me.data.location.longitude } : null} onChange={setSpot} />
          </Suspense>
        ) : (
          <Button type="button" variant="ghost" size="lg" className="w-full" onClick={() => setMap(true)}>
            <MapPin aria-hidden /> I'm not there now. Show me a map
          </Button>
        )}
      </fieldset>
      <div className="grid gap-5 sm:grid-cols-2">
        <div className="space-y-1.5">
          <Label htmlFor="move-day">Day you are moving</Label>
          <Input id="move-day" type="date" className="h-12 text-base" min={nairobiDate()} max={nairobiDate(60)} value={day} onChange={(e) => setDay(e.target.value)} {...aria("day")} />
          {error("day")}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="move-phone">Phone to call about the move</Label>
          <Input id="move-phone" type="tel" inputMode="tel" className="h-12 text-base" value={phone} onChange={(e) => setPhone(e.target.value)} {...aria("phone")} />
          {error("phone")}
        </div>
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="move-notes">Anything we should know? (optional)</Label>
        <Textarea id="move-notes" rows={3} maxLength={500} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </div>
      {ask.isError && <p role="alert" className="text-sm text-danger">{errorMessage(ask.error)}</p>}
      <Button type="submit" size="lg" className="w-full" disabled={ask.isPending}>
        {ask.isPending && <Loader2 className="animate-spin" aria-hidden />} Ask to move my internet
      </Button>
      <p className="text-sm text-muted-foreground">Asking costs nothing. If there is a fee, you see it first and nothing is booked until you agree.</p>
    </form>
  );
}

function MoveStatusView({ move: m, onAgain }: { move: MyMove; onAgain: () => void }) {
  const qc = useQueryClient();
  const [cancelling, setCancelling] = useState(false);
  const saved = (r: { move: MyMove | null }) => {
    qc.setQueryData(MY_MOVE_KEY, r);
    void qc.invalidateQueries({ queryKey: ["subscription"] });
    void qc.invalidateQueries({ queryKey: ["my-credit"] });
  };
  const failed = (e: unknown) => {
    toast({ title: "That didn't work", description: errorMessage(e), variant: "destructive" });
    // The price or the stage changed meanwhile: show it as it is now.
    if (isApiError(e) && e.status === 409) void qc.invalidateQueries({ queryKey: MY_MOVE_KEY });
  };
  const accept = useMutation({ mutationFn: () => myMoveApi.accept(m.id, m.feeKes ?? 0), onSuccess: saved, onError: failed });
  const cancel = useMutation({ mutationFn: () => myMoveApi.cancel(m.id), onSuccess: (r) => (saved(r), setCancelling(false)), onError: (e) => (failed(e), setCancelling(false)) });
  const fee = m.feeKes ?? 0;
  const back = m.feePaid ? refundOf(fee, m.refundPercent) : 0;
  const visit = windowText(m.visitStart, m.visitEnd);
  const open = isOpenMove(m);
  return (
    <>
      <section className="space-y-4 rounded-xl border border-border bg-card p-5 shadow-xs" aria-live="polite">
        <div className="flex items-start gap-3">
          {m.status === "done" ? <CheckCircle2 className="mt-0.5 h-6 w-6 shrink-0 text-success" aria-hidden /> : <Truck className="mt-0.5 h-6 w-6 shrink-0 text-primary" aria-hidden />}
          <div className="min-w-0">
            <h2 className="text-lg font-semibold">{moveHeadline(m)}</h2>
            <p className="text-sm text-muted-foreground">
              {m.status === "new" && "We'll answer here and by SMS. You don't need to do anything."}
              {m.status === "offered" && (m.offerNote ?? "We reach your new place. This is what moving your internet costs.")}
              {m.status === "accepted" && "We'll tell you the day and time here and by SMS."}
              {m.status === "booked" && (visit ? `${m.technician ? `${m.technician.split(" ")[0]} comes` : "We come"} ${visit}.` : "We'll tell you the time soon.")}
              {m.status === "done" && "Your address with us is now the new one."}
              {m.status === "not_covered" && (m.closeReason || "Your internet where you live now stays as it is.")}
              {m.status === "cancelled" && `Your internet where you live now stays as it is.${m.refundedKes ? ` KES ${m.refundedKes.toLocaleString("en-KE")} is back on your account.` : ""}`}
            </p>
          </div>
        </div>
        <dl className="divide-y divide-border border-y border-border text-sm">
          <Line label="New place">{[m.address, m.area].filter(Boolean).join(", ")}{m.hasPin && <span className="block text-muted-foreground">With a pin on the map</span>}</Line>
          <Line label="Moving day">{showDay(m.moveDate)}</Line>
          <Line label="Phone">{showPhone(m.phone)}</Line>
          {m.feeKes != null && <Line label="Moving fee">{fee === 0 ? "Free" : <><Money amount={fee} /> {m.feePaid ? "· paid" : m.status === "offered" ? "" : open ? "· not paid yet" : ""}</>}</Line>}
          <Line label="Reference"><span className="font-mono">{m.ref}</span></Line>
        </dl>

        {m.status === "offered" && (
          <div className="space-y-2">
            <Button size="lg" className="w-full" onClick={() => accept.mutate()} disabled={accept.isPending}>
              {accept.isPending && <Loader2 className="animate-spin" aria-hidden />} Agree to <Money amount={fee} />
            </Button>
            <p className="text-sm text-muted-foreground">It is added to your bill. {refundWords(fee, m.refundPercent)}</p>
          </div>
        )}
        {m.invoiceId && (m.status === "accepted" || m.status === "booked") && <PayFee key={m.invoiceId} invoiceId={m.invoiceId} phone={m.phone} />}
        {open && m.canCancel && (
          <Button variant="ghost" className="w-full text-danger" onClick={() => setCancelling(true)}>
            {m.status === "offered" ? "No thanks, cancel the move" : "Cancel the move"}
          </Button>
        )}
        {open && !m.canCancel && <p className="text-sm text-muted-foreground">The technician is on the way. Call us if you need to stop the move.</p>}
        {!open && <Button variant="outline" size="lg" className="w-full" onClick={onAgain}>I'm moving again</Button>}
      </section>

      <AlertDialog open={cancelling} onOpenChange={setCancelling}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Cancel the move?</AlertDialogTitle>
            <AlertDialogDescription>
              Your internet stays where you live now.
              {m.feePaid && (back ? ` KES ${back.toLocaleString("en-KE")} of the KES ${fee.toLocaleString("en-KE")} fee goes back to your account.` : " The fee you paid is not returned.")}
              {m.invoiceId && " You won't be asked for the fee."}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep the move</AlertDialogCancel>
            <AlertDialogAction disabled={cancel.isPending} onClick={(e) => (e.preventDefault(), cancel.mutate())}>{cancel.isPending ? "Cancelling…" : "Cancel the move"}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

function Line({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="grid grid-cols-[7rem_1fr] gap-3 py-2.5">
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="min-w-0 break-words font-medium">{children}</dd>
    </div>
  );
}

const WAITING = new Set(["pending", "processing"]);

/** The bill of the move from their phone. The key stays until the server answers, so a lost reply can't charge twice. */
function PayFee({ invoiceId, phone: first }: { invoiceId: string; phone: string }) {
  const qc = useQueryClient();
  const key = useRef(newIdempotencyKey());
  const [phone, setPhone] = useState(first);
  const [paymentId, setPaymentId] = useState<string | null>(null);
  const start = useMutation({
    mutationFn: () => initiatePayment({ invoiceId, phone: phone.trim(), idempotencyKey: key.current }),
    onSuccess: (p) => setPaymentId(p.id),
    onError: (e) => {
      if (isApiError(e) && e.status > 0) key.current = newIdempotencyKey();
    },
  });
  const pay = useQuery({
    queryKey: ["move-payment", paymentId],
    queryFn: async () => {
      const p = await getPaymentStatus(paymentId!);
      if (p.status === "success") void qc.invalidateQueries({ queryKey: MY_MOVE_KEY });
      return p;
    },
    enabled: !!paymentId,
    refetchInterval: (q) => (q.state.data && !WAITING.has(q.state.data.status) ? false : 3_000),
  });
  const status = pay.data?.status;
  const waiting = !!paymentId && (!status || WAITING.has(status));
  const failed = !!status && !WAITING.has(status) && status !== "success";
  if (status === "success") return <p className="rounded-lg bg-success-soft px-3 py-2 text-sm font-medium text-success">Paid. Thank you.</p>;
  return (
    <div className="space-y-3 rounded-lg border border-border p-4">
      {waiting ? (
        <p className="flex items-center gap-2 text-sm font-medium"><Loader2 className="h-4 w-4 animate-spin" aria-hidden /> Check your phone and enter your M-Pesa PIN</p>
      ) : (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (failed) {
              key.current = newIdempotencyKey();
              setPaymentId(null);
            }
            if (isKenyanMobile(phone) && !start.isPending) start.mutate();
          }}
        >
          <div className="space-y-1.5">
            <Label htmlFor="fee-phone">M-Pesa number</Label>
            <Input id="fee-phone" type="tel" inputMode="tel" className="h-12 text-base" value={phone} onChange={(e) => setPhone(e.target.value)} aria-invalid={!isKenyanMobile(phone)} />
          </div>
          {(failed || start.isError) && <p role="alert" className="text-sm text-danger">{start.isError ? errorMessage(start.error) : "The payment did not go through. You can try again."}</p>}
          <Button type="submit" size="lg" className="w-full" disabled={start.isPending || !isKenyanMobile(phone)}>{start.isPending ? "Sending…" : "Pay the fee with M-Pesa"}</Button>
        </form>
      )}
      <p className="text-sm text-muted-foreground">Or pay it together with your package: <Link to="/app/subscription" className="font-medium text-primary underline">other ways to pay</Link>.</p>
    </div>
  );
}
