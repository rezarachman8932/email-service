import sgMail, { MailDataRequired } from '@sendgrid/mail';
import { config } from '../config';
import { EmailJobData, EmailRecipient } from '../types/email.types';
import logger from '../utils/logger';

sgMail.setApiKey(config.sendgrid.apiKey);

function normalizeRecipients(
  to: EmailJobData['to']
): Array<{ email: string; name?: string }> {
  return Array.isArray(to) ? to : [to];
}

function buildFromField(from?: EmailRecipient): EmailRecipient {
  return from ?? config.sendgrid.defaultFrom;
}

export async function sendViaSendGrid(
  job: EmailJobData
): Promise<{ sendgridMessageId: string }> {
  const msg: MailDataRequired = {
    from: buildFromField(job.from),
    to: normalizeRecipients(job.to),
    cc: job.cc,
    bcc: job.bcc,
    replyTo: job.replyTo,
    subject: job.subject,
    html: job.html,
    text: job.text,
    attachments: job.attachments?.map((a) => ({
      filename: a.filename,
      content: a.content,
      type: a.type,
      disposition: a.disposition ?? 'attachment',
      contentId: a.contentId,
    })),
    templateId: job.templateId,
    dynamicTemplateData: job.templateData,
    categories: job.tags,
    // customArgs are echoed back in all SendGrid webhook events —
    // this is how we correlate webhook events back to our messageId
    customArgs: {
      messageId: job.messageId,
    },
    sendAt: job.scheduledAt
      ? Math.floor(new Date(job.scheduledAt).getTime() / 1000)
      : undefined,
  };

  logger.debug({ messageId: job.messageId }, 'Calling SendGrid API');

  const [response] = await sgMail.send(msg);

  const sendgridMessageId =
    (response.headers['x-message-id'] as string) ?? 'unknown';

  return { sendgridMessageId };
}
