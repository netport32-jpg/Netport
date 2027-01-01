import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import { zPageQuery } from '../common/pagination';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { EquipmentCollectionsService } from './equipment-collections.service';

const zWhen = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
const zNote = z.string().trim().max(500).nullable().optional();
const listSchema = zPageQuery.extend({ show: z.enum(['waiting', 'closed']).default('waiting') }).strict();
const bookSchema = z
  .object({ assigneeId: z.uuid().nullable().optional(), scheduledStart: zWhen.nullable().optional(), scheduledEnd: zWhen.nullable().optional(), note: zNote })
  .strict()
  .refine((b) => !b.scheduledEnd || (!!b.scheduledStart && b.scheduledEnd > b.scheduledStart), { message: 'The end must be after the start', path: ['scheduledEnd'] });
const closeSchema = z.object({ outcome: z.enum(['collected', 'lost', 'written_off']), condition: z.enum(['good', 'faulty']).optional(), note: zNote }).strict();

/** Network → Equipment → To collect. */
@Controller('network/equipment/collections')
export class EquipmentCollectionsController {
  constructor(private readonly collections: EquipmentCollectionsService) {}

  @RequirePermissions('equipment.view')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal, @Query(zBody(listSchema)) q: z.infer<typeof listSchema>) {
    return this.collections.list(s, q);
  }

  @RequirePermissions('equipment.view')
  @Get(':id/history')
  history(@Param('id', ParseUUIDPipe) id: string) {
    return this.collections.history(id);
  }

  @RequirePermissions('equipment.manage', 'jobs.manage')
  @Audit('equipment.collection_booked', 'equipment_collection')
  @Post(':id/job')
  book(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(bookSchema)) b: z.infer<typeof bookSchema>) {
    return this.collections.book(s, id, b);
  }

  @RequirePermissions('equipment.manage')
  @Audit('equipment.collection_closed', 'equipment_collection')
  @Post(':id/close')
  close(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string, @Body(zBody(closeSchema)) b: z.infer<typeof closeSchema>) {
    return this.collections.close(s, id, b);
  }
}
