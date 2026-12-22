import { Body, Controller, Delete, Get, Header, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { CUSTOM_FIELD_ENTITIES, CustomFieldsService, customFieldInputSchema, customFieldPatchSchema } from './custom-fields.service';
import { importPayloadSchema, MAX_IMPORT_COLUMNS, type ImportPayload } from './import-fields';
import { ImportsService, mappingInputSchema } from './imports.service';

const listQuery = z.object({ entity: z.enum(CUSTOM_FIELD_ENTITIES).optional(), includeArchived: z.enum(['true', 'false']).optional() }).strict();
const archiveBody = z.object({ archived: z.boolean() }).strict();
const fieldsBody = z.object({ target: z.enum(['customers', 'payments']), headers: z.array(z.string().max(120)).max(MAX_IMPORT_COLUMNS) }).strict();
const targetQuery = z.object({ target: z.enum(['customers', 'payments']).optional() }).strict();

/** The ISP's own fields (MASTER_PLAN §25.2). Anyone who sees customers sees their fields. */
@Controller('custom-fields')
export class CustomFieldsController {
  constructor(private readonly fields: CustomFieldsService) {}

  @RequirePermissions('customers.search')
  @Get()
  list(@Query(zBody(listQuery)) q: z.infer<typeof listQuery>) {
    return this.fields.list(q.entity, { includeArchived: q.includeArchived === 'true' });
  }

  @RequirePermissions('settings.manage')
  @Audit('custom_field.create', 'custom_field')
  @Post()
  create(@CurrentStaff() s: StaffPrincipal, @Body(zBody(customFieldInputSchema)) b: z.infer<typeof customFieldInputSchema>) {
    return this.fields.create(s.tenantId, b);
  }

  @RequirePermissions('settings.manage')
  @Audit('custom_field.update', 'custom_field')
  @Patch(':id')
  update(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(customFieldPatchSchema)) b: z.infer<typeof customFieldPatchSchema>) {
    return this.fields.update(id, b);
  }

  @RequirePermissions('settings.manage')
  @Audit('custom_field.archive', 'custom_field')
  @Post(':id/archive')
  @HttpCode(200)
  archive(@Param('id', ParseUUIDPipe) id: string, @Body(zBody(archiveBody)) b: z.infer<typeof archiveBody>) {
    return this.fields.archive(id, b.archived);
  }
}

/** Mapping importer (MASTER_PLAN §25.1). */
@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @RequirePermissions('customers.import')
  @Post('fields')
  @HttpCode(200)
  fields(@Body(zBody(fieldsBody)) b: z.infer<typeof fieldsBody>) {
    return this.imports.fields(b.target, b.headers);
  }

  @RequirePermissions('customers.import')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @Post('dry-run')
  @HttpCode(200)
  dryRun(@CurrentStaff() s: StaffPrincipal, @Body(zBody(importPayloadSchema)) b: ImportPayload) {
    return this.imports.dryRun(s.tenantId, b);
  }

  @RequirePermissions('customers.import')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Audit('customer.import', 'import_run')
  @Post()
  run(@CurrentStaff() s: StaffPrincipal, @Body(zBody(importPayloadSchema)) b: ImportPayload) {
    return this.imports.run(s, b);
  }

  @RequirePermissions('customers.import')
  @Get()
  list() {
    return this.imports.list();
  }

  @RequirePermissions('customers.import')
  @Get('mappings')
  mappings(@Query(zBody(targetQuery)) q: z.infer<typeof targetQuery>) {
    return this.imports.mappings(q.target);
  }

  @RequirePermissions('customers.import')
  @Post('mappings')
  saveMapping(@CurrentStaff() s: StaffPrincipal, @Body(zBody(mappingInputSchema)) b: z.infer<typeof mappingInputSchema>) {
    return this.imports.saveMapping(s, b);
  }

  @RequirePermissions('customers.import')
  @Delete('mappings/:id')
  deleteMapping(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.deleteMapping(id);
  }

  @RequirePermissions('customers.import')
  @Get(':id')
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.get(id);
  }

  @RequirePermissions('customers.import')
  @Header('Content-Type', 'text/csv; charset=utf-8')
  @Header('Content-Disposition', 'attachment; filename="import-problems.csv"')
  @Get(':id/errors.csv')
  errorsCsv(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.errorsCsv(id);
  }

  @RequirePermissions('customers.import')
  @Audit('customer.import_undo', 'import_run')
  @Post(':id/undo')
  @HttpCode(200)
  undo(@Param('id', ParseUUIDPipe) id: string) {
    return this.imports.undo(id);
  }
}
