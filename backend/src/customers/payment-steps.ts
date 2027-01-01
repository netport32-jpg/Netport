import type { PaymentStatus, SuspensionReason } from '../database/schema';

export type StepKey = 'received' | 'matched' | 'credited' | 'online';
/** waiting: nothing to do yet; stuck: it will not move on by itself; skipped: not part of this payment. */
export type StepState = 'done' | 'waiting' | 'stuck' | 'skipped';
export interface PaymentStep {
  key: StepKey;
  state: StepState;
  at: string | null;
  text: string;
  /** What happens next, or what to do. Only when the step is not done. */
  next: string | null;
}

/** Everything the steps are worked out from. Gathered in payment-steps.service.ts. */
export interface PaymentFacts {
  status: PaymentStatus;
  method: string;
  createdAt: Date;
  paidAt: Date | null;
  /** The provider, or a person who vouched for it, said how much arrived. */
  amountKnown: boolean;
  failureReason: string | null;
  typedAccount: string | null;
  held: boolean;
  hasCustomer: boolean;
  reseller: boolean;
  /** When the money reached the account of the customer who has it now. */
  creditedAt: Date | null;
  movedAt: Date | null;
  reversedAt: Date | null;
  service: {
    onHold: SuspensionReason | null;
    /** A package bought with this money, or with this money and more. */
    boughtAt: Date | null;
    hasPackage: boolean;
    live: boolean;
    paused: boolean;
    expiresAt: Date | null;
    /** What is still missing for the next period. */
    missingKes: number;
    /** What the router was told for that purchase, newest state per line. */
    commands: { status: 'queued' | 'running' | 'applied' | 'failed' | 'skipped'; at: Date; appliedAt: Date | null; error: string | null }[];
  } | null;
}

const kes = (n: number) => `KES ${n.toLocaleString('en-KE')}`;
/** A router that has not answered after this long needs somebody to look. */
const ROUTER_SLOW_MS = 10 * 60_000;
const MAYBE_TAKEN: PaymentStatus[] = ['failed', 'cancelled', 'expired'];

/**
 * Received, matched, credited, internet on. One answer for staff and the customer: the same steps in
 * the same state. Only the words differ: the customer gets no router errors, names or internal reasons.
 */
export function paymentSteps(f: PaymentFacts, staff: boolean, now = new Date()): PaymentStep[] {
  const say = (forStaff: string, forCustomer: string) => (staff ? forStaff : forCustomer);
  const step = (key: StepKey, state: StepState, at: Date | null, text: string, next: string | null = null): PaymentStep => ({ key, state, at: at?.toISOString() ?? null, text, next });
  const later = (key: StepKey, text = ''): PaymentStep => step(key, 'waiting', null, text);
  const gone = (from: StepKey[]): PaymentStep[] => from.map((k) => step(k, 'skipped', null, ''));

  // ---- received
  let received: PaymentStep;
  const money = !!f.creditedAt || f.amountKnown;
  if (money) received = step('received', 'done', f.paidAt ?? f.createdAt, 'The money arrived.');
  else if (MAYBE_TAKEN.includes(f.status)) {
    const text = f.status === 'cancelled' ? 'The payment was cancelled on the phone.' : f.status === 'expired' ? 'No answer came about this payment in time.' : 'The payment did not go through.';
    return [
      step(
        'received',
        'stuck',
        null,
        staff && f.failureReason ? `${text} (${f.failureReason})` : text,
        say('If the customer has a payment code, find the payment by that code or record it with the code.', 'If money left your phone, send the payment code to your provider. If not, pay again.'),
      ),
      ...gone(['matched', 'credited', 'online']),
    ];
  } else if (f.status === 'pending_approval') received = step('received', 'waiting', null, say('Somebody typed in this payment. The money itself is not confirmed yet.', 'We have your payment code. Your provider is checking that the money arrived.'));
  else {
    return [
      step('received', 'waiting', null, say('The customer was asked to pay and has not finished.', 'Waiting for you to finish paying.'), say('It closes by itself when nothing arrives.', 'Look at your phone and enter your PIN. If nothing shows, try again.')),
      later('matched'),
      later('credited'),
      later('online'),
    ];
  }

  // ---- matched
  if (!f.hasCustomer && !f.reseller) {
    return [
      received,
      step('matched', 'stuck', null, f.typedAccount ? `No customer has the account number "${f.typedAccount}".` : 'We do not know which customer paid.', 'Open Payments, find it under the payments that need a customer, and choose who paid.'),
      later('credited'),
      later('online'),
    ];
  }
  const matched = f.movedAt && staff ? step('matched', 'done', f.movedAt, 'Staff moved it to the right customer.') : step('matched', 'done', f.method === 'c2b' || f.method === 'statement' ? (f.creditedAt ?? f.createdAt) : f.createdAt, say(f.reseller ? 'It belongs to this reseller.' : 'It belongs to this customer.', 'It is linked to your account.'));

  // ---- credited
  if (!f.creditedAt) {
    const credited = f.held
      ? step('credited', 'stuck', null, say('It may be the same money as another payment, so it is not counted yet.', 'Your provider is checking this payment.'), say('Open Payments, Possible repeats, and choose whether it is the same money.', 'You do not need to do anything. Contact your provider if it takes long.'))
      : f.status === 'pending_approval'
        ? step('credited', 'stuck', null, say('A second staff member has not approved it yet.', 'Your provider has not approved it yet.'), say('Open Payments and approve or reject it. The person who typed it in cannot.', 'You do not need to do anything. Contact your provider if it takes long.'))
        : step('credited', 'waiting', null, 'Adding it to the account.');
    return [received, matched, credited, later('online')];
  }
  if (f.status === 'reversed') {
    return [received, matched, step('credited', 'stuck', f.reversedAt, 'This payment was refunded or taken back. It no longer counts.', null), ...gone(['online'])];
  }
  const credited = step('credited', 'done', f.creditedAt, say(f.reseller ? 'Added to the reseller’s balance.' : 'Added to the customer’s account.', 'Added to your account.'));
  if (f.reseller || !f.service) return [received, matched, credited, ...gone(['online'])];

  // ---- internet on
  const s = f.service;
  const online = (): PaymentStep => {
    if (s.onHold) {
      return step(
        'online',
        'stuck',
        null,
        say(`Staff switched this customer off (${s.onHold === 'abuse' ? 'misuse' : 'other reason'}). A payment does not lift that.`, 'Your provider put your account on hold. Your money is kept.'),
        say('When it is settled, choose Activate on the customer.', 'Contact your provider.'),
      );
    }
    if (s.boughtAt) {
      if (!s.live && !s.paused) return step('online', 'done', s.boughtAt, `It paid for time that has ended since.`);
      if (s.paused) return step('online', 'skipped', null, 'The package is paused. It goes on when the pause ends.');
      const failed = s.commands.find((c) => c.status === 'failed');
      if (failed) {
        return step(
          'online',
          'stuck',
          null,
          say(`Paid, but the router was not switched${failed.error ? `: ${failed.error}` : '.'}`, 'Your package is paid, but your internet is not switched on yet. Your provider can see this.'),
          say('Check that the router is online, then choose Restore under Network on the customer.', 'Turn your router off and on. Contact your provider if it stays off.'),
        );
      }
      const open = s.commands.find((c) => c.status === 'queued' || c.status === 'running');
      if (open) {
        return now.getTime() - open.at.getTime() > ROUTER_SLOW_MS
          ? step('online', 'stuck', null, say('The router has not answered yet.', 'Switching your internet on takes longer than usual.'), say('We keep trying. Check that the router is online.', 'We keep trying. Contact your provider if it stays off.'))
          : step('online', 'waiting', null, 'Switching the internet on. This takes about a minute.');
      }
      const at = s.commands.reduce<Date | null>((m, c) => (c.appliedAt && (!m || c.appliedAt > m) ? c.appliedAt : m), null);
      return step('online', 'done', at ?? s.boughtAt, at ? 'The internet was switched on.' : 'The package is paid. The internet was already on.');
    }
    if (!s.hasPackage) return step('online', 'skipped', null, say('This customer has no package yet.', 'You have no package yet.'), say('Choose Change plan on the customer.', 'Choose a package to use this money.'));
    if (s.paused) return step('online', 'skipped', null, 'The package is paused. The money is kept.');
    if (s.live) return step('online', 'done', f.creditedAt, 'The internet was already on. The money is kept for the next package.');
    return step('online', 'stuck', null, s.missingKes > 0 ? `The money does not cover the package yet. ${kes(s.missingKes)} is missing.` : 'The package has ended and was not renewed.', s.missingKes > 0 ? say('The internet goes on when the rest is paid.', `Pay ${kes(s.missingKes)} more and your internet goes on.`) : say('Choose Change plan on the customer to start a package with this money.', 'Choose a package to use your money.'));
  };
  return [received, matched, credited, online()];
}
