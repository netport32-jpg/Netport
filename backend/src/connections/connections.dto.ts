import { z } from 'zod';
import { zPageQuery } from '../common/pagination';
import { zEmail, zPatch, zPhone } from '../common/zod.pipe';
import { REQUEST_STATUSES } from '../database/schema';
import { GATEWAY_IDS } from '../payments/gateways/gateway-providers';
import { MAX_DAYS_AHEAD, nairobiDay } from './connection-rules';

const zKey = z.string().trim().min(8).max(80);
const zEmailOrNone = z.union([z.literal(''), zEmail]);
export const zDay = z.iso.date().refine((d) => d >= nairobiDay() && d <= nairobiDay(MAX_DAYS_AHEAD), `Pick a day from today up to ${MAX_DAYS_AHEAD} days ahead`);

const person = {
  fullName: z.string().trim().min(2).max(120),
  phone: zPhone,
  altPhone: zPhone.nullable().optional(),
  email: zEmailOrNone.nullable().optional(),
  /** Estate, building or landmark. */
  area: z.string().trim().min(2).max(120),
  address: z.string().trim().max(200).nullable().optional(),
  planId: z.uuid().nullable().optional(),
  preferredDate: zDay.nullable().optional(),
  notes: z.string().trim().max(500).nullable().optional(),
};
const place = {
  lat: z.number().min(-90).max(90).nullable().optional(),
  lng: z.number().min(-180).max(180).nullable().optional(),
  accuracyM: z.number().min(0).max(1_000_000).nullable().optional(),
};

export const askSchema = z
  .object({
    ...person,
    ...place,
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9-]{3,40}$/, 'Invalid referral code')
      .optional(),
    idempotencyKey: zKey,
    captchaToken: z.string().trim().min(1).max(2048).optional(),
  })
  .strict();
export const addSchema = z.object({ ...person, ...place, idempotencyKey: zKey }).strict();
export const patchSchema = zPatch(z.object(person));
export const paySchema = z.object({ idempotencyKey: zKey, phone: zPhone.optional() }).strict();
export const checkoutSchema = z.object({ idempotencyKey: zKey, provider: z.enum(GATEWAY_IDS), returnOrigin: z.string().url().max(200) }).strict();
export const emptySchema = z.object({}).strict();

export const listSchema = zPageQuery.extend({ status: z.enum(['open', ...REQUEST_STATUSES]).default('open'), search: z.string().trim().max(80).optional() }).strict();
export const noteSchema = z.object({ note: z.string().trim().max(300).optional() }).strict();
export const cancelSchema = z.object({ reason: z.string().trim().min(3, 'Say why, in a few words').max(300) }).strict();
export const zWhen = z.iso
  .datetime({ offset: true })
  .transform((v) => new Date(v))
  .nullable()
  .optional();
export const bookSchema = z
  .object({ planId: z.uuid().optional(), assigneeId: z.uuid().nullable().optional(), scheduledStart: zWhen, scheduledEnd: zWhen, notes: z.string().trim().max(1000).nullable().optional() })
  .strict()
  .refine((b) => !b.scheduledEnd || (!!b.scheduledStart && b.scheduledEnd > b.scheduledStart), { path: ['scheduledEnd'], message: 'The visit must end after it starts' });
export const promptSchema = z.object({ idempotencyKey: zKey }).strict();
export const settingsSchema = z.object({ payWhen: z.enum(['after_install', 'before_visit']), remindAfterHours: z.number().int().min(1).max(48), websiteForm: z.boolean(), moveRefundPercent: z.number().int().min(0).max(100).default(100) }).strict();
