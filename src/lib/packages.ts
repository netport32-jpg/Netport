/** Package display and form helpers shared by staff and subscriber screens (§5.2). */
import { z } from "zod";
import type { PlanInput } from "./admin-api";
import type { PackageChannel, PackageKind, PackageVisibility, Plan, Validity, ValidityUnit } from "./types";

const UNIT_LABEL: Record<ValidityUnit, [string, string]> = {
  minutes: ["minute", "minutes"],
  hours: ["hour", "hours"],
  days: ["day", "days"],
  months: ["month", "months"],
};
const SHORT: Record<ValidityUnit, string> = { minutes: "min", hours: "h", days: "d", months: "mo" };

export const VALIDITY_UNITS: ValidityUnit[] = ["minutes", "hours", "days", "months"];

/** The validity a plan sells, also for payloads from before validity existed. */
export function validityOf(p: Pick<Plan, "validity" | "billingCycleDays">): Validity {
  return p.validity ?? { unit: "days", value: p.billingCycleDays };
}

/** "30 days", "1 month", "3 hours"; 7 days reads "1 week". */
export function validityLabel(v: Validity): string {
  if (v.unit === "days" && v.value % 7 === 0 && v.value < 28) {
    const w = v.value / 7;
    return `${w} ${w === 1 ? "week" : "weeks"}`;
  }
  const [one, many] = UNIT_LABEL[v.unit];
  return `${v.value} ${v.value === 1 ? one : many}`;
}

/** Compact suffix for prices: "/30d", "/1mo", "/3h". */
export function validityShort(v: Validity): string {
  return `${v.value}${SHORT[v.unit]}`;
}

/** "50 GB", "750 MB". */
export function dataLabel(mb: number): string {
  if (mb >= 1024) {
    const gb = mb / 1024;
    return `${Number.isInteger(gb) ? gb : gb.toFixed(1)} GB`;
  }
  return `${mb} MB`;
}

/** "10 Mbps" or "10/5 Mbps" when upload differs. */
export function speedLabel(p: Pick<Plan, "speedMbps" | "uploadMbps">): string {
  return p.uploadMbps && p.uploadMbps !== p.speedMbps ? `${p.speedMbps}/${p.uploadMbps} Mbps` : `${p.speedMbps} Mbps`;
}

/** Short facts for a package card: speed, period, cap, window. */
export function packageFacts(p: Plan): string[] {
  const facts = [speedLabel(p), validityLabel(validityOf(p))];
  if (p.dataCapMb) facts.push(p.fupMbps ? `${dataLabel(p.dataCapMb)} then ${p.fupMbps} Mbps` : `${dataLabel(p.dataCapMb)} data`);
  if (p.timeWindow) facts.push(`${p.timeWindow.start}–${p.timeWindow.end}`);
  if (p.deviceLimit && p.deviceLimit > 1) facts.push(`${p.deviceLimit} devices`);
  return facts;
}

export const VISIBILITY_LABEL: Record<NonNullable<Plan["visibility"]>, string> = {
  public: "Everyone",
  segment: "Selected customers",
  allowlist: "Named customers",
  hidden: "Hidden",
  grandfathered: "Current holders only",
};

// ------------------------------------------------------------------ editor form


const int = (min: number, max: number) => z.coerce.number().int().min(min).max(max);
/** Empty input → null (the optional numeric fields). */
const optionalInt = (min: number, max: number) =>
  z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.number().int().min(min).max(max).nullable());

export const packageFormSchema = z
  .object({
    name: z.string().trim().min(2, "At least 2 characters").max(40),
    kind: z.enum(["pppoe", "hotspot", "static"]),
    speedMbps: int(1, 100_000),
    uploadMbps: optionalInt(1, 100_000),
    price: int(0, 10_000_000),
    validityValue: int(1, 1000),
    validityUnit: z.enum(["minutes", "hours", "days", "months"]),
    description: z.string().trim().max(300),
    features: z.string().trim().max(1000),
    isActive: z.boolean(),
    isPopular: z.boolean(),
    badge: z.string().trim().max(20),
    burstOn: z.boolean(),
    burstDown: optionalInt(1, 100_000),
    burstUp: optionalInt(1, 100_000),
    burstThreshold: int(10, 100),
    burstSeconds: int(1, 3600),
    capGb: z.preprocess((v) => (v === "" || v === null || v === undefined ? null : v), z.coerce.number().min(0.1).max(100_000).nullable()),
    fupMbps: optionalInt(1, 100_000),
    windowOn: z.boolean(),
    windowStart: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"),
    windowEnd: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "HH:MM"),
    deviceLimit: int(1, 50),
    serviceProfile: z.string().trim().max(64),
    visibleOn: z.array(z.enum(["portal", "app", "reseller"])),
    visibility: z.enum(["public", "hidden", "segment", "allowlist", "grandfathered"]),
    ruleTags: z.string().trim().max(500),
    ruleStatuses: z.array(z.enum(["pending", "active", "expired", "suspended"])),
    ruleMinTenureDays: optionalInt(0, 3650),
  })
  .superRefine((f, ctx) => {
    const up = f.uploadMbps ?? f.speedMbps;
    if (f.burstOn && (!f.burstDown || !f.burstUp || f.burstDown <= f.speedMbps || f.burstUp <= up)) {
      ctx.addIssue({ code: "custom", path: ["burstDown"], message: "Burst speeds must be above the normal speed" });
    }
    if (f.fupMbps && !f.capGb) ctx.addIssue({ code: "custom", path: ["fupMbps"], message: "Set a data cap first" });
    if (f.fupMbps && f.fupMbps >= f.speedMbps) ctx.addIssue({ code: "custom", path: ["fupMbps"], message: "Must be below the normal speed" });
    if (f.windowOn && f.windowStart === f.windowEnd) ctx.addIssue({ code: "custom", path: ["windowEnd"], message: "Start and end must differ" });
    if (f.visibility === "segment" && !splitList(f.ruleTags).length && !f.ruleStatuses.length && f.ruleMinTenureDays === null) {
      ctx.addIssue({ code: "custom", path: ["ruleTags"], message: "Add at least one rule for who sees this package" });
    }
    if (f.visibility !== "hidden" && f.visibility !== "grandfathered" && !f.visibleOn.length) {
      ctx.addIssue({ code: "custom", path: ["visibleOn"], message: "Pick where it is sold" });
    }
  });
export type PackageForm = z.input<typeof packageFormSchema>;
export type PackageFormValues = z.output<typeof packageFormSchema>;

export const splitList = (s: string) =>
  [...new Set(s.split(",").map((x) => x.trim()).filter(Boolean))];

const MB_PER_GB = 1024;

export function packageFormFrom(p?: Plan | null): PackageForm {
  const v = p ? validityOf(p) : { unit: "days" as const, value: 30 };
  return {
    name: p?.name ?? "",
    kind: (p?.kind ?? "pppoe") as PackageKind,
    speedMbps: p?.speedMbps ?? 10,
    uploadMbps: p?.uploadMbps && p.uploadMbps !== p.speedMbps ? p.uploadMbps : "",
    price: p?.price ?? 1500,
    validityValue: v.value,
    validityUnit: v.unit,
    description: p?.description ?? "",
    features: (p?.features ?? []).join(", "),
    isActive: p?.isActive ?? true,
    isPopular: p?.isPopular ?? false,
    badge: p?.badge ?? "",
    burstOn: !!p?.burst,
    burstDown: p?.burst?.downMbps ?? "",
    burstUp: p?.burst?.upMbps ?? "",
    burstThreshold: p?.burst?.thresholdPct ?? 75,
    burstSeconds: p?.burst?.seconds ?? 16,
    capGb: p?.dataCapMb ? Math.round((p.dataCapMb / MB_PER_GB) * 10) / 10 : "",
    fupMbps: p?.fupMbps ?? "",
    windowOn: !!p?.timeWindow,
    windowStart: p?.timeWindow?.start ?? "06:00",
    windowEnd: p?.timeWindow?.end ?? "23:00",
    deviceLimit: p?.deviceLimit ?? 1,
    serviceProfile: p?.serviceProfile ?? "",
    visibleOn: (p?.visibleOn ?? ["portal", "app", "reseller"]) as PackageChannel[],
    visibility: (p?.visibility ?? "public") as PackageVisibility,
    ruleTags: (p?.visibilityRules?.tags ?? []).join(", "),
    ruleStatuses: p?.visibilityRules?.statuses ?? [],
    ruleMinTenureDays: p?.visibilityRules?.minTenureDays ?? "",
  };
}

/** API payload; switched-off sections are sent as null so an edit can remove them. */
export function packagePayload(f: PackageFormValues): PlanInput {
  const tags = splitList(f.ruleTags).map((t) => t.toLowerCase());
  return {
    name: f.name,
    kind: f.kind,
    speedMbps: f.speedMbps,
    uploadMbps: f.uploadMbps,
    price: f.price,
    validity: { unit: f.validityUnit, value: f.validityValue },
    description: f.description,
    features: splitList(f.features),
    isActive: f.isActive,
    isPopular: f.isPopular,
    badge: f.badge || null,
    burst: f.burstOn && f.burstDown && f.burstUp ? { downMbps: f.burstDown, upMbps: f.burstUp, thresholdPct: f.burstThreshold, seconds: f.burstSeconds } : null,
    dataCapMb: f.capGb ? Math.round(f.capGb * MB_PER_GB) : null,
    fupMbps: f.capGb ? f.fupMbps : null,
    timeWindow: f.windowOn ? { start: f.windowStart, end: f.windowEnd } : null,
    deviceLimit: f.deviceLimit,
    serviceProfile: f.serviceProfile || null,
    visibleOn: f.visibleOn,
    visibility: f.visibility,
    visibilityRules:
      f.visibility === "segment"
        ? {
            ...(tags.length ? { tags } : {}),
            ...(f.ruleStatuses.length ? { statuses: f.ruleStatuses } : {}),
            ...(f.ruleMinTenureDays !== null ? { minTenureDays: f.ruleMinTenureDays } : {}),
          }
        : null,
  };
}
