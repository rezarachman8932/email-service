import { Worker, Job, UnrecoverableError } from 'bullmq';
import { config } from '../config';
import { EmailJobData } from '../types/email.types';
import { sendViaSendGrid } from '../services/sendgrid.service';
import { updateEmailStatus, isSuppressed } from '../db/emailMessage.model';
import logger from '../utils/logger';

export function startEmailWorker(): Worker<EmailJobData> {
  const worker = new Worker<EmailJobData>(
    config.queue.name,
    async (job: Job<EmailJobData>) => {
      const { messageId } = job.data;

      logger.info(
        { messageId, attempt: job.attemptsMade + 1, total: config.queue.attempts },
        'Processing email job'
      );

      await updateEmailStatus(messageId, 'processing');

      // ── Suppression check ─────────────────────────────────────────────────
      const recipients = Array.isArray(job.data.to) ? job.data.to : [job.data.to];
      const suppressedList = await Promise.all(
        recipients.map(async (r) => ({
          email: r.email,
          suppressed: await isSuppressed(r.email),
        }))
      );
      const allSuppressed = suppressedList.every((r) => r.suppressed);

      if (allSuppressed) {
        logger.warn({ messageId, suppressedList }, 'All recipients are suppressed — skipping');
        await updateEmailStatus(messageId, 'failed', {
          errorMessage: 'All recipients are on the suppression list',
        });
        // Don't throw — we don't want this to be retried
        throw new UnrecoverableError('All recipients suppressed');
      }

      // ── Send via SendGrid ─────────────────────────────────────────────────
      try {
        const { sendgridMessageId } = await sendViaSendGrid(job.data);

        await updateEmailStatus(messageId, 'sent', { sendgridMessageId });

        logger.info({ messageId, sendgridMessageId }, 'Email sent successfully');
      } catch (error: unknown) {
        const err = error as { code?: number; message?: string; response?: { body?: unknown } };

        logger.error(
          { messageId, code: err.code, body: err.response?.body, message: err.message },
          'SendGrid send failed'
        );

        // 4xx = client error — bad payload, invalid API key, etc.
        // These will never succeed on retry, so mark as permanently failed.
        if (err.code && err.code >= 400 && err.code < 500) {
          await updateEmailStatus(messageId, 'failed', {
            errorMessage: `SendGrid 4xx error: ${err.message}`,
          });
          throw new UnrecoverableError(`SendGrid client error [${err.code}]: ${err.message}`);
        }

        // 5xx / network errors — let BullMQ retry with exponential backoff
        await updateEmailStatus(messageId, 'queued', {
          errorMessage: `Attempt ${job.attemptsMade + 1} failed: ${err.message}`,
        });

        throw error; // re-throw to trigger BullMQ retry
      }
    },
    {
      connection: config.redis,
      concurrency: config.queue.concurrency,
      limiter: {
        // Hard cap on SendGrid API calls to stay within your plan limits
        max: config.queue.rateLimitMax,
        duration: config.queue.rateLimitDuration,
      },
    }
  );

  // ── Worker event listeners ──────────────────────────────────────────────────

  worker.on('completed', (job) => {
    logger.info({ messageId: job.data.messageId, jobId: job.id }, 'Job completed');
  });

  worker.on('failed', async (job, error) => {
    if (!job) return;
    const { messageId } = job.data;

    if (job.attemptsMade >= config.queue.attempts) {
      await updateEmailStatus(messageId, 'failed', {
        errorMessage: `Permanently failed after ${job.attemptsMade} attempts: ${error.message}`,
      });
      logger.error(
        { messageId, attempts: job.attemptsMade },
        'Email job permanently failed — moved to dead-letter state'
      );
      // TODO: send alert (Slack / PagerDuty / email) here
    }
  });

  worker.on('error', (error) => {
    logger.error({ error }, 'BullMQ worker error');
  });

  logger.info(
    { concurrency: config.queue.concurrency, queue: config.queue.name },
    'Email worker started'
  );

  return worker;
}
