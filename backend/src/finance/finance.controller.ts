import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { zBody, zEmail, zKes } from '../common/zod.pipe';
import { EXPENSE_CATEGORIES } from '../database/schema';
import { FinanceService } from './finance.service';

const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use YYYY-MM-DD');
const zRange = z
  .object({ from: zDay, to: zDay })
  .strict()
  .refine((r) => r.from <= r.to, { message: '"from" must not be after "to"', path: ['to'] })
  .refine((r) => (Date.parse(r.to) - Date.parse(r.from)) / 86_400_000 <= 731, { message: 'Pick at most two years', path: ['from'] });

const zLine = z
  .object({
    description: z.string().trim().min(1).max(200),
    quantity: z.number().positive().max(100_000),
    unitPrice: zKes,
    taxable: z.boolean().default(true),
  })
  .strict();
const zBillTo = z
  .object({
    name: z.string().trim().min(1).max(120),
    email: z.union([z.literal(''), zEmail]).nullable().optional(),
    phone: z.string().trim().max(20).nullable().optional(),
    address: z.string().trim().max(300).nullable().optional(),
    kraPin: z
      .string()
      .trim()
      .regex(/^[AP]\d{9}[A-Z]$/i, 'KRA PINs look like A123456789B')
      .nullable()
      .optional()
      .or(z.literal('')),
  })
  .strict();
const docBase = z
  .object({
    kind: z.enum(['invoice', 'quote']),
    customerId: z.uuid().nullable().optional(),
    billTo: zBillTo.nullable().optional(),
    issueDate: zDay,
    dueDate: zDay.nullable().optional(),
    lines: z.array(zLine).min(1).max(100),
    pricesIncludeTax: z.boolean().optional(),
    taxRateBp: z.number().int().min(0).max(5000).optional(),
    notes: z.string().trim().max(2000).nullable().optional(),
  })
  .strict();
const docSchema = docBase.refine((d) => d.customerId || d.billTo?.name, { message: 'Choose a customer or type who it is for', path: ['billTo'] });
const docPatch = docBase.omit({ kind: true }).partial().strict();
const docList = zPageQuery
  .extend({
    kind: z.enum(['invoice', 'quote']),
    status: z.enum(['draft', 'sent', 'paid', 'void', 'accepted', 'declined', 'converted']).optional(),
    search: z.string().trim().max(80).optional(),
  })
  .strict();
const docStatus = z.object({ status: z.enum(['sent', 'paid', 'void', 'accepted', 'declined']) }).strict();

const expenseBase = z
  .object({
    spentOn: zDay,
    category: z.enum(EXPENSE_CATEGORIES),
    vendor: z.string().trim().max(120).nullable().optional(),
    description: z.string().trim().min(1).max(300),
    amount: zKes.refine((v) => v >= 1, 'At least KES 1'),
    taxAmount: zKes.optional(),
    reference: z.string().trim().max(80).nullable().optional(),
  })
  .strict();

const taxSchema = z
  .object({
    vatEnabled: z.boolean().optional(),
    vatRateBp: z.number().int().min(0).max(5000).optional(),
    pricesIncludeVat: z.boolean().optional(),
    kraPin: z
      .string()
      .trim()
      .toUpperCase()
      .regex(/^[AP]\d{9}[A-Z]$/, 'KRA PINs look like P051234567X')
      .nullable()
      .optional(),
    invoiceFooter: z.string().trim().max(1000).nullable().optional(),
  })
  .strict();

/** Finance: invoices & quotes the ISP writes, expenses, VAT. */
@Controller('finance')
export class FinanceController {
  constructor(private readonly finance: FinanceService) {}

  @RequirePermissions('finance.view')
  @Get('tax')
  tax() {
    return this.finance.taxSettings();
  }

  @RequirePermissions('settings.payments')
  @Audit('finance.tax_settings', 'tenant_settings')
  @Put('tax')
  setTax(@CurrentStaff() s: StaffPrincipal, @Body(zBody(taxSchema)) b: z.infer<typeof taxSchema>) {
    return this.finance.updateTaxSettings(s.tenantId, b);
  }

  @RequirePermissions('finance.view')
  @Get('vat-summary')
  vat(@Query(zBody(zRange)) q: z.infer<typeof zRange>) {
    return this.finance.vatSummary(q);
  }

  // ---------------- invoices & quotes

  @RequirePermissions('finance.view')
  @Get('documents')
  list(@Query(zBody(docList)) q: z.infer<typeof docList>) {
    return this.finance.listDocuments(q);
  }

  @RequirePermissions('finance.view')
  @Get('documents/:id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.getDocument(id);
  }

  @RequirePermissions('invoices.manage')
  @Audit('finance.document_create', 'sales_document')
  @Post('documents')
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(docSchema)) b: z.infer<typeof docSchema>) {
    return this.finance.createDocument(s, { ...b, billTo: b.billTo ? { ...b.billTo, kraPin: b.billTo.kraPin || null, email: b.billTo.email || null } : null });
  }

  @RequirePermissions('invoices.manage')
  @Audit('finance.document_update', 'sales_document')
  @Patch('documents/:id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(docPatch)) b: z.infer<typeof docPatch>) {
    return this.finance.updateDocument(id, { ...b, billTo: b.billTo ? { ...b.billTo, kraPin: b.billTo.kraPin || null, email: b.billTo.email || null } : b.billTo });
  }

  @RequirePermissions('invoices.manage')
  @Audit('finance.document_status', 'sales_document')
  @Post('documents/:id/status')
  status(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(docStatus)) b: z.infer<typeof docStatus>) {
    return this.finance.setStatus(id, b.status);
  }

  @RequirePermissions('invoices.manage')
  @Audit('finance.quote_convert', 'sales_document')
  @Post('documents/:id/convert')
  convert(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.finance.convertQuote(s, id);
  }

  @RequirePermissions('invoices.manage')
  @Audit('finance.document_delete', 'sales_document')
  @Delete('documents/:id')
  remove(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.deleteDraft(id);
  }

  /** Read only: old repeated payments and what they added to reported income. */
  @RequirePermissions('finance.view')
  @Get('payment-duplicates')
  paymentDuplicates(@Query(zBody(zPageQuery.strict())) q: z.infer<typeof zPageQuery>) {
    return this.finance.paymentDuplicates(q);
  }

  // ---------------- expenses

  @RequirePermissions('finance.view')
  @Get('expenses')
  expenses(@Query(zBody(zRange)) q: z.infer<typeof zRange>) {
    return this.finance.expenseReport(q);
  }

  @RequirePermissions('expenses.manage')
  @Audit('finance.expense_create', 'expense')
  @Post('expenses')
  addExpense(@CurrentStaff() s: StaffPrincipal, @Body(zBody(expenseBase)) b: z.infer<typeof expenseBase>) {
    return this.finance.createExpense(s, b);
  }

  @RequirePermissions('expenses.manage')
  @Audit('finance.expense_update', 'expense')
  @Patch('expenses/:id')
  editExpense(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(expenseBase.partial().strict())) b: Partial<z.infer<typeof expenseBase>>) {
    return this.finance.updateExpense(id, b);
  }

  @RequirePermissions('expenses.manage')
  @Audit('finance.expense_delete', 'expense')
  @Delete('expenses/:id')
  deleteExpense(@Param('id', ParseUUIDPipe) id: string) {
    return this.finance.deleteExpense(id);
  }
}
