// ─── Email Status ────────────────────────────────────────────────────────────

export type EmailStatus =
  | 'queued'
  | 'processing'
  | 'sent'
  | 'delivered'
  | 'opened'
  | 'clicked'
  | 'bounced'
  | 'failed'
  | 'deferred'
  | 'spam_report'
  | 'cancelled';

// ─── Core Models ─────────────────────────────────────────────────────────────

export interface EmailRecipient {
  email: string;
  name?: string;
}

export interface EmailAttachment {
  filename: string;
  content: string;   // base64-encoded string
  type: string;      // MIME type e.g. 'application/pdf', 'image/png'
  disposition?: 'attachment' | 'inline';
  contentId?: string; // for inline attachments referenced in HTML
}

// ─── Payload ─────────────────────────────────────────────────────────────────

export interface SendEmailPayload {
  from?: EmailRecipient;       // falls back to DEFAULT_FROM_* env vars
  to: EmailRecipient | EmailRecipient[];
  cc?: EmailRecipient[];
  bcc?: EmailRecipient[];
  replyTo?: EmailRecipient;
  subject: string;
  html?: string;
  text?: string;
  attachments?: EmailAttachment[];
  templateId?: string;                     // SendGrid dynamic template ID
  templateData?: Record<string, unknown>;  // variables for the template
  tags?: string[];                         // for analytics / filtering
  priority?: 'high' | 'normal' | 'low';
  scheduledAt?: Date;                      // delay delivery until this time
  idempotencyKey?: string;                 // prevent duplicate sends
}

// ─── Queue Job ───────────────────────────────────────────────────────────────

export interface EmailJobData extends SendEmailPayload {
  messageId: string;
  createdAt: string;
}

// ─── DB Record ───────────────────────────────────────────────────────────────

export interface EmailRecord {
  messageId: string;
  status: EmailStatus;
  payload: SendEmailPayload;
  sendgridMessageId?: string;
  errorMessage?: string;
  attempts: number;
  createdAt: Date;
  updatedAt: Date;
  events: EmailEvent[];
}

export interface EmailEvent {
  event: EmailStatus;
  timestamp: Date;
  email?: string;
  reason?: string;
  raw?: Record<string, unknown>;
}

// ─── API ─────────────────────────────────────────────────────────────────────

export interface SendEmailResponse {
  messageId: string;
  status: 'queued';
}

export interface BroadcastEmailResponse {
  messageIds: string[];
  count: number;
  status: 'queued';
}

export interface StatusResponse extends EmailRecord {}

export interface SaveEmailRecordInput {
  messageId: string;
  status: EmailStatus;
  payload: SendEmailPayload;
  attempts: number;
}
