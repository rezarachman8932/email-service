import { startEmailWorker } from './queue/email.worker';
import logger from './utils/logger';
import { db } from './db/client';

const worker = startEmailWorker();

// ── Graceful shutdown ─────────────────────────────────────────────────────────
const shutdown = async (signal: string) => {
  logger.info({ signal }, 'Worker shutdown signal received');

  await worker.close();
  logger.info('Worker closed — no new jobs will be picked up');

  await db.end();
  logger.info('Database pool closed');

  process.exit(0);
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT',  () => shutdown('SIGINT'));

process.on('uncaughtException', (err) => {
  logger.fatal({ err }, 'Uncaught exception in worker');
  process.exit(1);
});

process.on('unhandledRejection', (reason) => {
  logger.fatal({ reason }, 'Unhandled rejection in worker');
  process.exit(1);
});
