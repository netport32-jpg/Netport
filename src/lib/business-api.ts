import { api } from "./api";

type AgeKey = "not_due" | "1_7" | "8_30" | "31_60" | "over_60";
type TrialStep = "signed_up" | "router" | "customer" | "payment" | "paid_netport";

export interface BusinessMonth {
  month: string;
  startKes: number;
  newKes: number;
  grownKes: number;
  shrunkKes: number;
  lostKes: number;
  endKes: number;
  newIsps: number;
  lostIsps: number;
  paying: number;
  complete: boolean;
}

/** NetPort's own business figures (GET /platform/business). Totals per ISP, never an ISP's customers. */
export interface BusinessOverview {
  generatedAt: string;
  recurring: {
    lastCompleteMonth: string;
    months: BusinessMonth[];
    invoices: { monthlyKes: number; paidAheadUsedKes: number; paidAheadKes: number; otherKes: number; draftKes: number; totalKes: number };
  };
  trials: {
    steps: { step: TrialStep; isps: number; stoppedBefore: number }[];
    starting: number;
    settlingDays: number;
    erased: number;
    stuck: { tenantId: string; name: string; days: number; next: TrialStep; gone: boolean }[];
  };
  costs: {
    isps: {
      tenantId: string;
      name: string;
      period: string | null;
      income: { billKes: number; smsKes: number; aiKes: number };
      cost: { smsKes: number; aiKes: number };
      incomeKes: number;
      costKes: number;
      leftKes: number;
      smsSent: number;
      smsCostUnknown: number;
      whatsappMessages: number;
    }[];
    totals: { incomeKes: number; costKes: number; leftKes: number; smsCostUnknown: number; whatsappMessages: number };
    kesPerUsd: number;
  };
  usage: {
    isps: number;
    noCounts: number;
    tooNew: number;
    nearLimit: { tenantId: string; name: string; what: string; used: number; limit: number; state: "near" | "over" | "blocked" }[];
    falling: { tenantId: string; name: string; now: number; before: number; percent: number }[];
  };
  unpaid: { ages: { age: AgeKey; kes: number; bills: number }[]; totalKes: number; late: { tenantId: string; name: string; kes: number; days: number }[] };
  leaving: { left: number; notRecorded: number; pauseReasons: { reason: string; isps: number }[] };
  cohorts: { month: string; isps: number; kes: number; lastMonthKes: number; stillPaying: number }[];
}

export const AGE_LABEL: Record<AgeKey, string> = { not_due: "Not due yet", "1_7": "1 to 7 days late", "8_30": "8 to 30 days late", "31_60": "31 to 60 days late", over_60: "More than 60 days late" };
export const STEP_LABEL: Record<TrialStep, string> = {
  signed_up: "Signed up",
  router: "Connected a router",
  customer: "Added a first customer",
  payment: "Got a first customer payment",
  paid_netport: "Paid NetPort",
};

export const businessApi = { overview: () => api.get<BusinessOverview>("/platform/business") };
