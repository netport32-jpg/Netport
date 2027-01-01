import { z } from "zod";

export const phoneOrAccountSchema = z.object({
  identifier: z
    .string()
    .trim()
    .min(4, "Enter your phone, email or account number")
    .max(120, "Too long")
    .regex(/^(?:[+0-9A-Za-z\- ]+|[^\s@]+@[^\s@]+\.[^\s@]+)$/, "Enter a phone number, email or account number"),
});
export type PhoneOrAccount = z.infer<typeof phoneOrAccountSchema>;

export const otpSchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, "Enter the 6-digit code"),
});
export type OtpInput = z.infer<typeof otpSchema>;

export const ticketSchema = z.object({
  subject: z.string().trim().min(4, "Subject is too short").max(120),
  description: z.string().trim().min(10, "Tell us more (min 10 characters)").max(1000),
  priority: z.enum(["low", "normal", "high", "urgent"]),
});
export type TicketInput = z.infer<typeof ticketSchema>;

export const broadcastSchema = z.object({
  kind: z.enum(["offer", "notice"], { error: "Choose Offer or Service notice." }),
  type: z.enum(["promo", "outage", "system", "expiry"]),
  title: z.string().trim().min(4).max(100),
  body: z.string().trim().min(8).max(500),
  segment: z.enum(["all", "active", "expiring", "suspended"]),
  channels: z.array(z.enum(["in_app", "sms"])).min(1).max(2).optional(),
  templateId: z.string().uuid().nullable().optional(),
});
export type BroadcastInput = z.infer<typeof broadcastSchema>;

export const settingsSchema = z.object({
  ispName: z.string().trim().min(2).max(60),
  supportPhone: z.string().trim().min(6).max(20),
  supportEmail: z.string().trim().email().max(120),
  whatsappNumber: z.string().trim().min(6).max(20).optional().or(z.literal("")),
  primaryColor: z.string().trim().regex(/^#?[0-9a-fA-F]{6}$/, "Use a 6-digit hex color"),
});
export type SettingsInput = z.infer<typeof settingsSchema>;

export const tenantBrandingSchema = settingsSchema.extend({
  appName: z.string().trim().min(2).max(60),
  supportBanner: z.string().trim().max(160).optional().or(z.literal("")),
  logoUrl: z.string().trim().max(500).optional().or(z.literal("")),
  landingHeadline: z.string().trim().max(120).optional().or(z.literal("")),
  landingCtaLabel: z.string().trim().max(40).optional().or(z.literal("")),
  landingCtaUrl: z
    .string()
    .trim()
    .max(500)
    .optional()
    .or(z.literal(""))
    .refine((v) => !v || v.startsWith("/") || /^https:\/\//i.test(v), "Use https://… or a path like /auth/login"),
  enableRouterSelfService: z.boolean().optional().default(true),
  enableReferrals: z.boolean().optional().default(true),
  enableCampaigns: z.boolean().optional().default(true),
  enablePause: z.boolean().optional().default(false),
  pauseMaxDays: z.coerce.number().int().min(1, "At least 1 day").max(90, "At most 90 days").optional().default(30),
  pausesPerYear: z.coerce.number().int().min(1).max(12, "At most 12").optional().default(2),
  enableReboot: z.boolean().optional().default(false),
  speedTestUrl: z.union([z.literal(""), z.string().trim().url("A full link starting with https://").startsWith("https://", "Use an https:// link").max(200)]).optional().default(""),
});
export type TenantBrandingInput = z.infer<typeof tenantBrandingSchema>;

export const mpesaPhoneSchema = z.object({
  phone: z.string().trim().regex(/^(?:\+?254|0)[17]\d{8}$/, "Enter a valid Safaricom number"),
});
export type MpesaPhoneInput = z.infer<typeof mpesaPhoneSchema>;
