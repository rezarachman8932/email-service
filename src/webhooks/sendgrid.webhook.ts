import { Router, Request, Response } from 'express';
import crypto from 'crypto';
import { config } from '../config';
import { addEmailEvent, updateEmailStatus, addSuppression } from '../db/emailMessage.model';
import { EmailStatus } from '../types/email.types';
import logger from '../utils/logger';

const router = Router();

// ─── SendGrid event → our internal status ────────────────────────────────────
const eventStatusMap: Record<string, EmailStatus> = {
  delivered:  'delivered',
  open:       'opened',
  click:      'clicked',
  bounce:     'bounced',
  deferred:   'deferred',
  spamreport: 'spam_report',
  dropped:    'failed',
};

// These events should update the top-level status on the record
const terminalEvents = new Set<EmailStatus>([
  'delivered',
  'bounced',
  'failed',
  'spam_report',
]);

// ─── Webhook Signature Verification ──────────────────────────────────────────
// SendGrid signs the payload with your webhook key. ALWAYS verify this to
// prevent spoofed events from poisoning your status records.
function verifyWebhookSignature(req: Request): boolean {
  // ── Dev mode bypass ────────────────────────────────────────────────────────
  // When SKIP_WEBHOOK_SIGNATURE_VERIFICATION=true, skip HMAC check entirely.
  // This allows the simulate-webhook script to work locally without a real
  // SendGrid signing secret. NEVER enable in production.
  if (config.skipWebhookSignatureVerification) {
    logger.warn('Webhook signature verification SKIPPED (dev mode)');
    return true;
  }

  const signature = req.headers['x-twilio-email-event-webhook-signature'] as string;
  const timestamp  = req.headers['x-twilio-email-event-webhook-timestamp'] as string;

  if (!signature || !timestamp) return false;

  // Payload = timestamp + raw body (must use raw buffer, not parsed JSON)
  const payload = timestamp + (req.body as Buffer).toString();

  const expectedSig = crypto
    .createHmac('sha256', config.sendgrid.webhookSecret)
    .update(payload)
    .digest('base64');

  try {
    return crypto.timingSafeEqual(
      Buffer.from(signature),
      Buffer.from(expectedSig)
    );
  } catch {
    return false;
  }
}

// ─── POST /webhooks/sendgrid ──────────────────────────────────────────────────
router.post(
  '/webhooks/sendgrid',
  // Raw body required for signature verification — must come BEFORE JSON parsing
  (req, res, next) => {
    let data = Buffer.alloc(0);
    req.on('data', (chunk: Buffer) => { data = Buffer.concat([data, chunk]); });
    req.on('end', () => {
      (req as Request & { body: Buffer }).body = data;
      next();
    });
  },
  async (req: Request, res: Response) => {
    if (!verifyWebhookSignature(req)) {
      logger.warn({ ip: req.ip }, 'SendGrid webhook signature verification failed');
      res.status(401).json({ error: 'Unauthorized' });
      return;
    }

    let events: Record<string, unknown>[];
    try {
      events = JSON.parse((req.body as Buffer).toString());
    } catch {
      res.status(400).json({ error: 'Invalid JSON body' });
      return;
    }

    // Respond immediately so SendGrid doesn't retry on slow DB writes
    res.status(200).json({ received: true });

    // Process events asynchronously after response
    for (const event of events) {
      const messageId = event['messageId'] as string | undefined; // our customArg
      if (!messageId) continue;

      const sgEvent = event['event'] as string;
      const status  = eventStatusMap[sgEvent];
      if (!status) continue;

      const recipientEmail = event['email'] as string | undefined;

      try {
        await addEmailEvent(messageId, {
          event: status,
          timestamp: new Date((event['timestamp'] as number) * 1000),
          email: recipientEmail,
          reason: event['reason'] as string | undefined,
          raw: event,
        });

        // Update top-level status for final / terminal events
        if (terminalEvents.has(status)) {
          await updateEmailStatus(messageId, status);
        }

        // Auto-suppress bounced and spam-reported addresses
        if (status === 'bounced' && recipientEmail) {
          await addSuppression(recipientEmail, 'bounce');
        }
        if (status === 'spam_report' && recipientEmail) {
          await addSuppression(recipientEmail, 'spam_report');
        }

        logger.info({ messageId, status, recipientEmail }, 'Webhook event processed');
      } catch (err) {
        logger.error({ messageId, status, err }, 'Failed to process webhook event');
      }
    }
  }
);

// ─── POST /webhooks/unsubscribe ───────────────────────────────────────────────
// One-click unsubscribe endpoint (required by CAN-SPAM / GDPR / RFC 8058)
router.post('/webhooks/unsubscribe', async (req: Request, res: Response) => {
  const { email } = req.body as { email?: string };

  if (!email || typeof email !== 'string') {
    res.status(400).json({ error: 'email is required' });
    return;
  }

  await addSuppression(email, 'unsubscribe');
  logger.info({ email }, 'Unsubscribe request processed');
  res.status(200).json({ unsubscribed: true });
});

export default router;
