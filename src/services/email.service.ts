import { v4 as uuidv4 } from 'uuid';
import { enqueueEmail, enqueueBulkEmails, emailQueue } from '../queue/email.producer';
import {
  saveEmailRecord,
  getEmailRecord,
  findByIdempotencyKey,
  updateEmailStatus,
} from '../db/emailMessage.model';
import {
  SendEmailPayload,
  EmailRecord,
  SendEmailResponse,
  BroadcastEmailResponse,
} from '../types/email.types';
import { validateSendPayload, validateBroadcastPayload } from '../validators/email.validator';
import logger from '../utils/logger';

export class EmailService {
  // ─── Send (one sender → one or many recipients in the same email) ───────────

  async send(rawPayload: unknown): Promise<SendEmailResponse> {
    const payload = validateSendPayload(rawPayload) as SendEmailPayload;

    // ── Idempotency check ─────────────────────────────────────────────────────
    if (payload.idempotencyKey) {
      const existing = await findByIdempotencyKey(payload.idempotencyKey);
      if (existing) {
        logger.info(
          { messageId: existing.messageId, idempotencyKey: payload.idempotencyKey },
          'Duplicate request — returning existing messageId'
        );
        return { messageId: existing.messageId, status: 'queued' };
      }
    }

    const messageId = uuidv4();

    // Save record first — ensures we can track it even if the queue write fails
    await saveEmailRecord({ messageId, status: 'queued', payload, attempts: 0 });
    await enqueueEmail(payload, messageId);

    logger.info({ messageId }, 'Email queued');
    return { messageId, status: 'queued' };
  }

  // ─── Broadcast (same email content → each recipient as a separate send) ─────
  // Keeps recipient addresses private from each other.

  async broadcast(rawPayload: unknown): Promise<BroadcastEmailResponse> {
    const { recipients, ...basePayload } = validateBroadcastPayload(rawPayload) as {
      recipients: SendEmailPayload['to'][];
    } & Omit<SendEmailPayload, 'to'>;

    const items: Array<{ payload: SendEmailPayload; messageId: string }> = recipients.map(
      (to) => ({
        payload: { ...basePayload, to } as SendEmailPayload,
        messageId: uuidv4(),
      })
    );

    // Persist all records before enqueuing
    await Promise.all(
      items.map(({ payload, messageId }) =>
        saveEmailRecord({ messageId, status: 'queued', payload, attempts: 0 })
      )
    );

    await enqueueBulkEmails(items);

    logger.info({ count: items.length }, 'Broadcast emails queued');
    return {
      messageIds: items.map((i) => i.messageId),
      count: items.length,
      status: 'queued',
    };
  }

  // ─── Get status + full event history ────────────────────────────────────────

  async getStatus(messageId: string): Promise<EmailRecord | null> {
    return getEmailRecord(messageId);
  }

  // ─── Cancel a scheduled (delayed) email ─────────────────────────────────────

  async cancel(messageId: string): Promise<boolean> {
    const job = await emailQueue.getJob(`email:${messageId}`);
    if (!job) return false;

    const state = await job.getState();

    if (state === 'delayed' || state === 'waiting') {
      await job.remove();
      await updateEmailStatus(messageId, 'cancelled');
      logger.info({ messageId }, 'Scheduled email cancelled');
      return true;
    }

    logger.warn({ messageId, state }, 'Cannot cancel — job already processing');
    return false;
  }
}
