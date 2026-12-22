import type { LoggerService } from '@nestjs/common';

/**
 * A forgotten `await` should be logged, not take every ISP offline. An exception nothing caught
 * leaves unknown state behind, so there the process ends and the platform starts a clean one.
 */
export function installProcessGuards(logger: LoggerService): void {
  process.on('unhandledRejection', (reason) =>
    logger.error({ err: reason }, 'Unhandled promise rejection'),
  );
  process.on('uncaughtException', (err) => {
    logger.fatal?.({ err }, 'Uncaught exception: restarting');
    setTimeout(() => process.exit(1), 250);
  });
}
