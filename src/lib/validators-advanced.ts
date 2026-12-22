import { z } from "zod";
import { ALL_PERMISSION_CODES } from "./rbac";

const isoDate = z.string().min(1, "Required");

export const voucherSchema = z
  .object({
    code: z
      .string()
      .trim()
      .min(3, "Code is too short")
      .max(24, "Code is too long")
      .regex(/^[A-Z0-9_-]+$/i, "Letters, numbers, dashes only"),
    type: z.enum(["full", "percent", "fixed"]),
    value: z.coerce.number().int().min(0).max(1_000_000),
    eligiblePlanIds: z.array(z.string()).default([]),
    assignmentScope: z.enum(["public", "users", "segment"]),
    assignedUserIds: z.array(z.string()).optional().default([]),
    segment: z.enum(["all", "active", "expiring", "suspended"]).optional(),
    maxRedemptions: z.coerce.number().int().min(1).max(1_000_000).nullable().optional(),
    maxPerUser: z.coerce.number().int().min(1).max(100).default(1),
    validFrom: isoDate,
    validUntil: isoDate,
    isActive: z.boolean().default(true),
  })
  .superRefine((v, ctx) => {
    if (v.type === "percent" && (v.value < 1 || v.value > 100)) {
      ctx.addIssue({ path: ["value"], code: "custom", message: "Percent must be between 1 and 100" });
    }
    if (v.type === "fixed" && v.value < 1) {
      ctx.addIssue({ path: ["value"], code: "custom", message: "Enter a discount amount" });
    }
    if (new Date(v.validUntil) <= new Date(v.validFrom)) {
      ctx.addIssue({ path: ["validUntil"], code: "custom", message: "End date must be after start date" });
    }
    if (v.assignmentScope === "users" && (!v.assignedUserIds || v.assignedUserIds.length === 0)) {
      ctx.addIssue({ path: ["assignedUserIds"], code: "custom", message: "Pick at least one customer" });
    }
    if (v.assignmentScope === "segment" && !v.segment) {
      ctx.addIssue({ path: ["segment"], code: "custom", message: "Choose an audience" });
    }
  });
export type VoucherInput = z.infer<typeof voucherSchema>;

export const staffUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(60),
    /** false: a field member (installer, rigger) who is rated and assigned jobs but never signs in. */
    signIn: z.boolean(),
    email: z.string().trim().max(120).optional().or(z.literal("")),
    phone: z.string().trim().max(20).optional().or(z.literal("")),
    department: z.string().trim().max(40).optional().or(z.literal("")),
    roleIds: z.array(z.string()),
  })
  .superRefine((v, ctx) => {
    if (!v.signIn) return;
    if (!v.email || !z.string().email().safeParse(v.email).success) ctx.addIssue({ code: "custom", path: ["email"], message: "Enter a valid email" });
    if (!v.roleIds.length) ctx.addIssue({ code: "custom", path: ["roleIds"], message: "Assign at least one role" });
  });
export type StaffUserInput = z.infer<typeof staffUserSchema>;

export const staffRoleSchema = z.object({
  name: z.string().trim().min(2).max(40),
  description: z.string().trim().max(200).optional().or(z.literal("")),
  permissions: z
    .array(z.enum(ALL_PERMISSION_CODES as [string, ...string[]]))
    .min(1, "Pick at least one permission"),
});
export type StaffRoleInput = z.infer<typeof staffRoleSchema>;
