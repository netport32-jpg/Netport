import { Module } from '@nestjs/common';
import { TicketsController } from './tickets.controller';
import { TicketsService } from './tickets.service';
import { CategoriesService } from './categories.service';
import { FeedbackController } from './feedback.controller';
import { FeedbackService } from './feedback.service';

@Module({
  controllers: [TicketsController, FeedbackController],
  providers: [TicketsService, CategoriesService, FeedbackService],
  exports: [TicketsService, FeedbackService],
})
export class TicketsModule {}
