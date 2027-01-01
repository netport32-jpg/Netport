import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions, RequireStepUp } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { StatementDifferencesService } from './statement-differences.service';
import { StatementImportService } from './statement-import.service';
import { StatementUndoService } from './statement-undo.service';

const statementSchema = z
  .object({
    csv: z.string().min(10, 'The statement is empty.').max(5_000_000, 'This statement is over 5 MB. Download a shorter period and upload it in parts.'),
    provider: z.enum(['mpesa', 'bank']).default('mpesa'),
    fileName: z.string().trim().max(200).optional(),
    accountId: z.uuid().optional(),
    requestKey: z.uuid().optional(),
  })
  .strict();
const listSchema = zPageQuery.extend({ undo: z.enum(['requested']).optional() }).strict();
const linesSchema = zPageQuery.extend({ outcome: z.enum(['credited', 'claim', 'recorded', 'held', 'unmatched', 'small', 'error']).optional() }).strict();
const undoSchema = z.object({ reason: z.string().trim().min(3).max(250) }).strict();

/** Statement uploads: look first, then import; what earlier files did; and taking one back. */
@Controller('payments/statements')
export class StatementsController {
  constructor(
    private readonly statements: StatementImportService,
    private readonly undo: StatementUndoService,
    private readonly differences: StatementDifferencesService,
  ) {}

  /** What the file would do. Saves nothing. */
  @RequirePermissions('payments.import')
  @Post('preview')
  @HttpCode(200)
  preview(@CurrentStaff() s: StaffPrincipal, @Body(zBody(statementSchema)) b: z.infer<typeof statementSchema>) {
    return this.statements.preview(s, b);
  }

  /** Works everything out again from the file: the preview the browser saw is not trusted. */
  @RequirePermissions('payments.import')
  @RequireStepUp()
  @Audit('payment.statement_import', 'statement_import')
  @Post('import')
  import(@CurrentStaff() s: StaffPrincipal, @Body(zBody(statementSchema)) b: z.infer<typeof statementSchema>) {
    return this.statements.import(s, b);
  }

  @RequirePermissions('payments.import')
  @Get()
  list(@Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.statements.list(q);
  }

  @RequirePermissions('payments.import')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.statements.get(id);
  }

  @RequirePermissions('payments.import')
  @Get(':id/lines')
  lines(@Param('id', ParseUUIDPipe) id: string, @Query(zBody(linesSchema)) q: z.infer<typeof linesSchema>) {
    return this.statements.lines(id, q);
  }

  @RequirePermissions('payments.import')
  @Get(':id/differences')
  compare(@Param('id', ParseUUIDPipe) id: string) {
    return this.differences.forImport(id);
  }

  @RequirePermissions('payments.import', 'payments.refund')
  @RequireStepUp()
  @Audit('payment.statement_undo_request', 'statement_import')
  @Post(':id/undo')
  requestUndo(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(undoSchema)) b: z.infer<typeof undoSchema>) {
    return this.undo.request(s, id, b.reason);
  }

  @RequirePermissions('payments.import', 'payments.refund', 'payments.approve')
  @RequireStepUp()
  @Audit('payment.statement_undo_approve', 'statement_import')
  @Post(':id/undo/approve')
  approveUndo(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.undo.approve(s, id);
  }

  @RequirePermissions('payments.import', 'payments.refund', 'payments.approve')
  @Audit('payment.statement_undo_reject', 'statement_import')
  @Post(':id/undo/reject')
  rejectUndo(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.undo.reject(s, id);
  }
}
