import { db } from './client';
import {
  EmailRecord,
  EmailStatus,
  EmailEvent,
  SaveEmailRecordInput,
  SendEmailPayload,
} from '../types/email.types';
import logger from '../utils/logger';

// ─── Save a new email record ──────────────────────────────────────────────────

export async function saveEmailRecord(input: SaveEmailRecordInput): Promise<void> {
  await db.query(
    `INSERT INTO email_messages (message_id, status, payload, attempts, idempotency_key)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (idempotency_key) DO NOTHING`,
    [
      input.messageId,
      input.status,
      JSON.stringify(input.payload),
      input.attempts,
      input.payload.idempotencyKey ?? null,
    ]
  );
}

// ─── Update status ────────────────────────────────────────────────────────────

export async function updateEmailStatus(
  messageId: string,
  status: EmailStatus,
  extra: { sendgridMessageId?: string; errorMessage?: string } = {}
): Promise<void> {
  await db.query(
    `UPDATE email_messages
     SET status = $1::varchar,
         sendgrid_message_id = COALESCE($2::varchar, sendgrid_message_id),
         error_message = COALESCE($3::text, error_message),
         attempts = attempts + CASE WHEN $1 = 'processing' THEN 1 ELSE 0 END
     WHERE message_id = $4`,
    [status, extra.sendgridMessageId ?? null, extra.errorMessage ?? null, messageId]
  );
}

// ─── Add a webhook event ──────────────────────────────────────────────────────

export async function addEmailEvent(
  messageId: string,
  event: EmailEvent
): Promise<void> {
  await db.query(
    `INSERT INTO email_events (message_id, event, recipient, reason, raw, occurred_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      messageId,
      event.event,
      event.email ?? null,
      event.reason ?? null,
      event.raw ? JSON.stringify(event.raw) : null,
      event.timestamp,
    ]
  );
}

// ─── Get a full email record with events ─────────────────────────────────────

export async function getEmailRecord(messageId: string): Promise<EmailRecord | null> {
  const msgResult = await db.query(
    `SELECT message_id, status, payload, sendgrid_message_id, error_message, attempts, created_at, updated_at
     FROM email_messages WHERE message_id = $1`,
    [messageId]
  );

  if (msgResult.rows.length === 0) return null;

  const row = msgResult.rows[0];

  const eventsResult = await db.query(
    `SELECT event, occurred_at as timestamp, recipient as email, reason, raw
     FROM email_events WHERE message_id = $1 ORDER BY occurred_at ASC`,
    [messageId]
  );

  return {
    messageId: row.message_id,
    status: row.status,
    payload: row.payload as SendEmailPayload,
    sendgridMessageId: row.sendgrid_message_id,
    errorMessage: row.error_message,
    attempts: row.attempts,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    events: eventsResult.rows,
  };
}

// ─── Suppression list ─────────────────────────────────────────────────────────

export async function isSuppressed(email: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM email_suppressions WHERE email = $1 LIMIT 1`,
    [email.toLowerCase()]
  );
  return result.rows.length > 0;
}

export async function addSuppression(
  email: string,
  reason: 'bounce' | 'spam_report' | 'unsubscribe'
): Promise<void> {
  await db.query(
    `INSERT INTO email_suppressions (email, reason)
     VALUES ($1, $2)
     ON CONFLICT (email) DO NOTHING`,
    [email.toLowerCase(), reason]
  );
  logger.info({ email, reason }, 'Email added to suppression list');
}

// ─── Check idempotency key ────────────────────────────────────────────────────

export async function findByIdempotencyKey(
  key: string
): Promise<{ messageId: string } | null> {
  const result = await db.query(
    `SELECT message_id FROM email_messages WHERE idempotency_key = $1`,
    [key]
  );
  if (result.rows.length === 0) return null;
  return { messageId: result.rows[0].message_id };
}
