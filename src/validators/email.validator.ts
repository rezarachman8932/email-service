import { z } from 'zod';

// ─── Schemas ──────────────────────────────────────────────────────────────────

const recipientSchema = z.object({
  email: z.string().email('Invalid email address'),
  name: z.string().max(255).optional(),
});

const attachmentSchema = z.object({
  filename: z.string().min(1).max(255),
  content: z.string().min(1),   // base64
  type: z.string().min(1),      // MIME type
  disposition: z.enum(['attachment', 'inline']).optional(),
  contentId: z.string().optional(),
});

export const sendEmailSchema = z
  .object({
    from: recipientSchema.optional(),
    to: z.union([recipientSchema, z.array(recipientSchema).min(1).max(1000)]),
    cc: z.array(recipientSchema).max(100).optional(),
    bcc: z.array(recipientSchema).max(100).optional(),
    replyTo: recipientSchema.optional(),
    subject: z.string().min(1).max(998), // RFC 5321 limit
    html: z.string().optional(),
    text: z.string().optional(),
    attachments: z.array(attachmentSchema).max(10).optional(),
    templateId: z.string().optional(),
    templateData: z.record(z.unknown()).optional(),
    tags: z.array(z.string().max(255)).max(10).optional(),
    priority: z.enum(['high', 'normal', 'low']).optional(),
    scheduledAt: z.coerce
      .date()
      .min(new Date(), 'scheduledAt must be a future date')
      .optional(),
    idempotencyKey: z.string().max(255).optional(),
  })
  .refine(
    (data) => data.html || data.text || data.templateId,
    { message: 'At least one of: html, text, or templateId must be provided' }
  );

export const broadcastSchema = z.object({
  from: recipientSchema.optional(),
  recipients: z
    .array(z.union([recipientSchema, z.array(recipientSchema).min(1)]))
    .min(1)
    .max(10_000),
  cc: z.array(recipientSchema).max(100).optional(),
  bcc: z.array(recipientSchema).max(100).optional(),
  replyTo: recipientSchema.optional(),
  subject: z.string().min(1).max(998),
  html: z.string().optional(),
  text: z.string().optional(),
  attachments: z.array(attachmentSchema).max(10).optional(),
  templateId: z.string().optional(),
  templateData: z.record(z.unknown()).optional(),
  tags: z.array(z.string().max(255)).max(10).optional(),
  priority: z.enum(['high', 'normal', 'low']).optional(),
  scheduledAt: z.coerce.date().min(new Date()).optional(),
}).refine(
  (data) => data.html || data.text || data.templateId,
  { message: 'At least one of: html, text, or templateId must be provided' }
);

// ─── Validators ───────────────────────────────────────────────────────────────

export function validateSendPayload(data: unknown) {
  return sendEmailSchema.parse(data);
}

export function validateBroadcastPayload(data: unknown) {
  return broadcastSchema.parse(data);
}
