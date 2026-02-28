/**
 * simulate-webhook.ts
 *
 * Simulates SendGrid delivery event webhooks against your local server.
 * This replaces ngrok for local webhook testing — no public URL needed.
 *
 * Usage:
 *   npx ts-node scripts/simulate-webhook.ts <messageId> <event>
 *
 * Events: delivered | bounced | opened | clicked | deferred | spamreport | dropped
 *
 * Examples:
 *   npx ts-node scripts/simulate-webhook.ts abc-123 delivered
 *   npx ts-node scripts/simulate-webhook.ts abc-123 bounced
 *   npx ts-node scripts/simulate-webhook.ts abc-123 opened
 *
 * Prerequisites:
 *   - Your local server must be running (npm run dev)
 *   - SKIP_WEBHOOK_SIGNATURE_VERIFICATION=true must be set in .env
 *     (so the server accepts unsigned payloads from this script)
 */

import 'dotenv/config';
import crypto from 'crypto';
import http from 'http';

// ─── Config ───────────────────────────────────────────────────────────────────

const HOST    = process.env.LOCAL_HOST ?? 'localhost';
const PORT    = process.env.PORT ?? '3000';
const SECRET  = process.env.SENDGRID_WEBHOOK_SECRET ?? 'local-dev-secret';

const VALID_EVENTS = [
  'delivered',
  'bounced',
  'opened',
  'clicked',
  'deferred',
  'spamreport',
  'dropped',
] as const;

type SendGridEvent = (typeof VALID_EVENTS)[number];

// ─── Build payload ────────────────────────────────────────────────────────────

function buildPayload(messageId: string, event: SendGridEvent): string {
  const timestamp = Math.floor(Date.now() / 1000);

  const payload = [
    {
      email:      'test-recipient@example.com',
      timestamp,
      event,
      messageId,  // our customArg — echoed back by SendGrid
      sg_message_id: `sg-${messageId}.filterall`,
      ...(event === 'bounced' && {
        reason: '550 5.1.1 The email account does not exist',
        type:   'bounce',
      }),
      ...(event === 'clicked' && {
        url: 'https://example.com/tracked-link',
      }),
    },
  ];

  return JSON.stringify(payload);
}

// ─── Sign payload (matches SendGrid's HMAC scheme) ────────────────────────────

function signPayload(body: string, timestamp: number): string {
  const payload = String(timestamp) + body;
  return crypto
    .createHmac('sha256', SECRET)
    .update(payload)
    .digest('base64');
}

// ─── Send request ─────────────────────────────────────────────────────────────

function postWebhook(messageId: string, event: SendGridEvent): Promise<void> {
  return new Promise((resolve, reject) => {
    const body      = buildPayload(messageId, event);
    const timestamp = Math.floor(Date.now() / 1000);
    const signature = signPayload(body, timestamp);

    const options: http.RequestOptions = {
      hostname: HOST,
      port:     parseInt(PORT),
      path:     '/webhooks/sendgrid',
      method:   'POST',
      headers: {
        'Content-Type':   'application/json',
        'Content-Length': Buffer.byteLength(body),
        // SendGrid webhook headers — used for HMAC verification on the server
        'x-twilio-email-event-webhook-signature': signature,
        'x-twilio-email-event-webhook-timestamp': String(timestamp),
      },
    };

    const req = http.request(options, (res) => {
      let data = '';
      res.on('data', (chunk) => { data += chunk; });
      res.on('end', () => {
        if (res.statusCode === 200 || res.statusCode === 201) {
          console.log(`✅ Webhook accepted  [${res.statusCode}]  event="${event}"  messageId="${messageId}"`);
          console.log(`   Response: ${data}`);
          resolve();
        } else {
          console.error(`❌ Webhook rejected  [${res.statusCode}]`);
          console.error(`   Response: ${data}`);
          reject(new Error(`HTTP ${res.statusCode}`));
        }
      });
    });

    req.on('error', (err) => {
      console.error(`❌ Could not connect to ${HOST}:${PORT} — is the server running?`);
      console.error(`   Error: ${err.message}`);
      reject(err);
    });

    req.write(body);
    req.end();
  });
}

// ─── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<void> {
  const [, , messageId, event] = process.argv;

  if (!messageId || !event) {
    console.error('Usage: npx ts-node scripts/simulate-webhook.ts <messageId> <event>');
    console.error(`Events: ${VALID_EVENTS.join(' | ')}`);
    process.exit(1);
  }

  if (!VALID_EVENTS.includes(event as SendGridEvent)) {
    console.error(`Invalid event "${event}". Valid events: ${VALID_EVENTS.join(', ')}`);
    process.exit(1);
  }

  console.log(`\n📨 Simulating SendGrid "${event}" event for message: ${messageId}`);
  console.log(`   Target: http://${HOST}:${PORT}/webhooks/sendgrid\n`);

  await postWebhook(messageId, event as SendGridEvent);

  console.log(`\n💡 Check status: curl http://${HOST}:${PORT}/api/email/status/${messageId} -H "x-api-key: $(grep API_SECRET_KEY .env | cut -d= -f2)"\n`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
