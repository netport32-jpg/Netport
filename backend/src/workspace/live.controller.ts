import { Controller, Get, Req, Res } from '@nestjs/common';
import type { Request, Response } from 'express';
import { CurrentStaff, Principals } from '../common/decorators';
import type { StaffPrincipal } from '../common/principal';
import { LiveService } from './live.service';

/** Live console: menu counts and a stream of "something changed" signals. */
@Principals('staff')
@Controller('live')
export class LiveController {
  constructor(private readonly live: LiveService) {}

  @Get('nav-counts')
  async navCounts(@CurrentStaff() s: StaffPrincipal) {
    return { counts: await this.live.navCounts(s) };
  }

  @Get('stream')
  stream(@CurrentStaff() s: StaffPrincipal, @Req() req: Request, @Res() res: Response) {
    this.live.open(s, res, (fn) => req.on('close', fn));
  }
}
