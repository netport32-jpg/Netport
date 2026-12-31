import { useQueryClient } from "@tanstack/react-query";
import { REQUESTS_KEY, isKenyanMobile, requestKey, type ConnectionRequest, type RequestInput } from "@/lib/connection-requests-api";

/** The "not chosen yet" value: a select can't hold an empty one. */
export const NO_PLAN = "none";

export interface RequestDraft {
  fullName: string;
  phone: string;
  altPhone: string;
  email: string;
  area: string;
  address: string;
  planId: string;
  preferredDate: string;
  notes: string;
}

export const emptyDraft: RequestDraft = { fullName: "", phone: "", altPhone: "", email: "", area: "", address: "", planId: NO_PLAN, preferredDate: "", notes: "" };

export const draftOf = (r: ConnectionRequest): RequestDraft => ({
  fullName: r.fullName,
  phone: r.phone,
  altPhone: r.altPhone ?? "",
  email: r.email ?? "",
  area: r.area,
  address: r.address ?? "",
  planId: r.plan?.id ?? NO_PLAN,
  preferredDate: r.preferredDate ?? "",
  notes: r.notes ?? "",
});

export const inputOf = (d: RequestDraft): RequestInput => ({
  fullName: d.fullName.trim(),
  phone: d.phone.trim(),
  altPhone: d.altPhone.trim() || null,
  email: d.email.trim() || null,
  area: d.area.trim(),
  address: d.address.trim() || null,
  planId: d.planId === NO_PLAN ? null : d.planId,
  preferredDate: d.preferredDate || null,
  notes: d.notes.trim() || null,
});

/** The first thing to fix, or null when it can be saved. */
export function draftProblem(d: RequestDraft): { field: "fullName" | "phone" | "altPhone" | "area"; message: string } | null {
  if (d.fullName.trim().length < 2) return { field: "fullName", message: "Enter their name." };
  if (!isKenyanMobile(d.phone)) return { field: "phone", message: "Enter a mobile number like 0712 345 678." };
  if (d.altPhone.trim() && !isKenyanMobile(d.altPhone)) return { field: "altPhone", message: "Enter a mobile number like 0712 345 678, or leave it empty." };
  if (d.area.trim().length < 2) return { field: "area", message: "Enter the estate or building." };
  return null;
}

/** What is wrong with the visit window, or null. An empty window is allowed: the job is planned later. */
export function windowProblem(start: string, end: string, now = Date.now()): string | null {
  if (!start && end) return "Choose when the visit starts too.";
  if (start && new Date(start).getTime() < now) return "That time has passed. Choose a later one.";
  if (start && end && end <= start) return "The visit must end after it starts.";
  return null;
}

/** Puts the new state on screen at once and refreshes the lists it changed. */
export function useRequestSaved() {
  const qc = useQueryClient();
  return (r: ConnectionRequest) => {
    qc.setQueryData(requestKey(r.id), r);
    for (const queryKey of [REQUESTS_KEY, ["nav-counts"], ["ops", "ref-list"]]) void qc.invalidateQueries({ queryKey });
    if (r.jobId) void qc.invalidateQueries({ queryKey: ["admin", "jobs"] });
    if (r.customerId) void qc.invalidateQueries({ queryKey: ["admin", "customers"] });
  };
}
