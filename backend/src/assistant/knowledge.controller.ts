import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Post, UploadedFile, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { Throttle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import { z } from 'zod';
import { Audit, CurrentStaff, RequirePermissions } from '../common/decorators';
import { badRequest } from '../common/errors';
import type { StaffPrincipal } from '../common/principal';
import { zBody } from '../common/zod.pipe';
import { MAX_SOURCE_BYTES } from './knowledge-extract';
import { KnowledgeService } from './knowledge.service';

const textSchema = z.object({ title: z.string().trim().min(2).max(120), body: z.string().trim().min(20).max(150_000) }).strict();
const urlSchema = z.object({ url: z.url({ protocol: /^https?$/ }).max(2000) }).strict();
const searchSchema = z.object({ query: z.string().trim().min(2).max(300) }).strict();

/** AI assistant → What it knows: text, documents and web pages the assistant answers from. */
@Controller('assistant/knowledge')
export class KnowledgeController {
  constructor(private readonly knowledge: KnowledgeService) {}

  @RequirePermissions('assistant.manage')
  @Get()
  list(@CurrentStaff() s: StaffPrincipal) {
    return this.knowledge.list(s.tenantId);
  }

  @RequirePermissions('assistant.manage')
  @Audit('assistant.knowledge.add', 'assistant_knowledge')
  @Post('text')
  addText(@CurrentStaff() s: StaffPrincipal, @Body(zBody(textSchema)) b: z.infer<typeof textSchema>) {
    return this.knowledge.addText(s.tenantId, s.id, b.title, b.body);
  }

  @RequirePermissions('assistant.manage')
  @Audit('assistant.knowledge.add', 'assistant_knowledge')
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post('file')
  @UseInterceptors(FileInterceptor('file', { storage: memoryStorage(), limits: { fileSize: MAX_SOURCE_BYTES, files: 1 } }))
  addFile(@CurrentStaff() s: StaffPrincipal, @UploadedFile() file?: Express.Multer.File) {
    if (!file) throw badRequest('UPLOAD_EMPTY', 'Attach the document as multipart field "file"');
    return this.knowledge.addFile(s.tenantId, s.id, file.originalname, file.buffer);
  }

  @RequirePermissions('assistant.manage')
  @Audit('assistant.knowledge.add', 'assistant_knowledge')
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post('url')
  addUrl(@CurrentStaff() s: StaffPrincipal, @Body(zBody(urlSchema)) b: z.infer<typeof urlSchema>) {
    return this.knowledge.addUrl(s.tenantId, s.id, b.url);
  }

  @RequirePermissions('assistant.manage')
  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @Post(':id/refresh')
  refresh(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.refresh(s.tenantId, id);
  }

  /** "Try it": what the assistant would find for a question. */
  @RequirePermissions('assistant.manage')
  @Post('search')
  search(@CurrentStaff() s: StaffPrincipal, @Body(zBody(searchSchema)) b: z.infer<typeof searchSchema>) {
    return this.knowledge.search(s.tenantId, b.query);
  }

  @RequirePermissions('assistant.manage')
  @Audit('assistant.knowledge.remove', 'assistant_knowledge')
  @Delete(':id')
  remove(@CurrentStaff() s: StaffPrincipal, @Param('id', ParseUUIDPipe) id: string) {
    return this.knowledge.remove(s.tenantId, id);
  }
}
