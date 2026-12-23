import { Module } from '@nestjs/common';
import { NetportFeedbackController, PlatformFeedbackController } from './netport-feedback.controller';
import { NetportFeedbackService } from './netport-feedback.service';

@Module({
  controllers: [NetportFeedbackController, PlatformFeedbackController],
  providers: [NetportFeedbackService],
})
export class FeedbackModule {}
