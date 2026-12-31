import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger } from 'nestjs-pino';
import { SignalsService } from './alerts/signals.service';
import { WatchService } from './alerts/watch.service';
import { AppModule } from './app.module';
import { configureApp } from './app.setup';
import { installProcessGuards } from './common/process-guards';
import { env, isProd } from './config/env';
import { assertRightDatabase, guardStaging } from './config/staging-start';
import { DatabaseService } from './database/database.service';
import { WorkerHost } from './queues/worker.host';

/** RLS is only a guarantee if the runtime role can't bypass it. */
async function assertRuntimeRole(db: DatabaseService, logger: Logger) {
  const { rows } = await db.pool.query<{ rolsuper: boolean; rolbypassrls: boolean; current_user: string }>(
    'select current_user, rolsuper, rolbypassrls from pg_roles where rolname = current_user',
  );
  const r = rows[0];
  if (r && (r.rolsuper || r.rolbypassrls)) {
    const msg = `Database role "${r.current_user}" bypasses row-level security. Use a NOSUPERUSER NOBYPASSRLS role for DATABASE_URL.`;
    if (isProd) throw new Error(msg);
    logger.warn(msg);
  }
}

async function bootstrap() {
  guardStaging();
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: true, bodyParser: false });
  const logger = app.get(Logger);
  app.useLogger(logger);
  installProcessGuards(logger);
  configureApp(app);
  app.enableShutdownHooks();

  await assertRuntimeRole(app.get(DatabaseService), logger);
  await assertRightDatabase(app.get(DatabaseService).pool, logger);
  await app.listen(env.PORT, '0.0.0.0');
  logger.log(`NetPort API listening on :${env.PORT}`);

  app.get(WatchService).start();
  app.get(SignalsService).start();
  if (env.RUN_WORKERS_IN_WEB) await app.get(WorkerHost).start();
}

void bootstrap();
