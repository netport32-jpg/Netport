import 'reflect-metadata';
import { Module } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { Logger, LoggerModule } from 'nestjs-pino';
import { DOMAIN_MODULES } from './app.module';
import { installProcessGuards } from './common/process-guards';
import { loggerParams } from './logging';
import { WorkerHost } from './queues/worker.host';

@Module({ imports: [LoggerModule.forRoot(loggerParams), ...DOMAIN_MODULES] })
class WorkerAppModule {}

/** Background worker process: payments follow-ups, router commands, notifications, billing cycle. */
async function bootstrap() {
  const app = await NestFactory.createApplicationContext(WorkerAppModule, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  installProcessGuards(app.get(Logger));
  app.enableShutdownHooks();
  await app.get(WorkerHost).start();
}

void bootstrap();
