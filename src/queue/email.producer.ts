import { Queue, QueueOptions } from 'bullmq';
import { v4 as uuidv4 } from 'uuid';
import { config } from '../config';
import { SendEmailPayload, EmailJobData } from '../types/email.types';
import logger from '../utils/logger';

const queueOptions: QueueOptions = {
  connection: config.redis,
  defaultJobOptions: {
    attempts: config.queue.attempts,
    backoff: {
      type: 'exponential',
      delay: config.queue.backoffDelay,
    },
    // Keep the last N completed/failed jobs for visibility and debugging
    removeOnComplete: { count: 1_000 },
    removeOnFail: { count: 5_000 },
  },
};

export const emailQueue = new Queue<EmailJobData>(
  config.queue.name,
  queueOptions
);

emailQueue.on('error', (err) => {
  logger.error({ err }, 'BullMQ queue error');
});

const priorityMap: Record<string, number> = {
  high: 1,
  normal: 2,
  low: 3,
};

// ─── Enqueue a single email ───────────────────────────────────────────────────

export async function enqueueEmail(
  payload: SendEmailPayload,
  messageId: string
): Promise<void> {
  const jobData: EmailJobData = {
    ...payload,
    messageId,
    createdAt: new Date().toISOString(),
  };

  const priority = priorityMap[payload.priority ?? 'normal'];

  const delay = payload.scheduledAt
    ? Math.max(0, new Date(payload.scheduledAt).getTime() - Date.now())
    : undefined;

  await emailQueue.add(`email:${messageId}`, jobData, { priority, delay });

  logger.debug({ messageId, priority, delay }, 'Email job enqueued');
}

// ─── Enqueue many emails in one round-trip ────────────────────────────────────

export async function enqueueBulkEmails(
  items: Array<{ payload: SendEmailPayload; messageId: string }>
): Promise<void> {
  const jobs = items.map(({ payload, messageId }) => ({
    name: `email:${messageId}`,
    data: {
      ...payload,
      messageId,
      createdAt: new Date().toISOString(),
    } as EmailJobData,
    opts: {
      priority: priorityMap[payload.priority ?? 'normal'],
    },
  }));

  await emailQueue.addBulk(jobs);
  logger.debug({ count: jobs.length }, 'Bulk email jobs enqueued');
}
