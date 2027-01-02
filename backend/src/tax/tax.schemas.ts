import { z } from 'zod';
import { zPageQuery } from '../common/pagination';
import { addDays, cleanPin, kenyaDay, KRA_PIN, TAX_STEPS } from './tax-rules';

const words = (min: number, max: number) => z.string().trim().min(min).max(max);
export const zPin = z.string().transform(cleanPin).refine((v) => KRA_PIN.test(v), 'A KRA PIN is a letter (A or P), nine digits and a letter, like P051234567X');

export const detailsSchema = z
  .object({
    kraPin: zPin,
    registeredName: words(2, 200),
    address: words(3, 300),
    branch: words(1, 100).nullable(),
    vatRegistered: z.boolean(),
    chargesExcise: z.boolean(),
    hotspotSales: z.enum(['each', 'leave_out']),
  })
  .partial()
  .strict();
export const stepSchema = z.object({ step: z.enum(TAX_STEPS as [string, ...string[]]).transform((v) => v as 'agreement' | 'kra_signup' | 'accountant'), done: z.boolean() }).strict();
export const linesSchema = z
  .object({ lines: z.array(z.object({ key: words(1, 80), taxCode: z.enum(['A', 'B', 'C', 'D', 'E']), classCode: z.string().regex(/^\d{8}$/, 'A KRA item group has 8 digits') }).strict()).min(1).max(500) })
  .strict();
export const connectSchema = z.object({ environment: z.enum(['test', 'live']), apiKey: z.string().trim().min(10).max(500).regex(/^[\x21-\x7e]+$/, 'Copy the key without spaces') }).strict();
export const modeSchema = z.object({ mode: z.enum(['off', 'automatic', 'by_hand']), startDate: z.iso.date().optional() }).strict();
export const docsSchema = zPageQuery.extend({ show: z.enum(['all', 'to_fix', 'waiting', 'accepted', 'by_hand']).default('all'), environment: z.enum(['live', 'test']).default('live'), search: z.string().trim().max(60).optional() }).strict();
export const retrySchema = z.object({ buyerPin: z.union([zPin, z.null()]).optional() }).strict();
export const byHandSchema = z
  .object({
    kraNumber: z.string().trim().min(3).max(60).regex(/^[A-Za-z0-9/_-]+$/, 'Copy the number exactly as KRA shows it'),
    issuedOn: z.iso.date().refine((d) => d <= kenyaDay(new Date()) && d >= addDays(kenyaDay(new Date()), -400), 'Choose the day KRA shows on the invoice'),
  })
  .strict();
export const periodSchema = z.object({ from: z.iso.date(), to: z.iso.date() }).strict();
export const pinSchema = z.object({ kraPin: z.union([zPin, z.literal('').transform(() => null), z.null()]) }).strict();

const reason = words(5, 500);
export const stageSchema = z.object({ stage: z.enum(['hidden', 'practice', 'netport', 'chosen', 'all']), reason, withoutChecks: z.boolean().default(false) }).strict();
export const pauseSchema = z.object({ paused: z.boolean(), reason }).strict();
export const limitSchema = z.object({ limit: z.number().int().min(1).max(100_000) }).strict();
export const proofSchema = z.object({ key: z.enum(['accountant_rules', 'provider_written', 'kra_answer', 'isp_accountant']), confirmed: z.boolean(), note: words(3, 500) }).strict();
export const ispSchema = z.object({ allowed: z.boolean().optional(), exciseCleared: z.boolean().optional(), reason }).strict().refine((b) => b.allowed !== undefined || b.exciseCleared !== undefined, 'Nothing to change');
