import { validateSendPayload, validateBroadcastPayload } from '../validators/email.validator';

describe('validateSendPayload', () => {
  const validBase = {
    to: { email: 'recipient@example.com' },
    subject: 'Hello',
    html: '<p>Hello</p>',
  };

  it('accepts a valid minimal payload', () => {
    expect(() => validateSendPayload(validBase)).not.toThrow();
  });

  it('accepts multiple recipients in "to"', () => {
    const payload = {
      ...validBase,
      to: [
        { email: 'a@example.com' },
        { email: 'b@example.com', name: 'B' },
      ],
    };
    expect(() => validateSendPayload(payload)).not.toThrow();
  });

  it('rejects missing subject', () => {
    expect(() => validateSendPayload({ ...validBase, subject: '' })).toThrow();
  });

  it('rejects invalid email in "to"', () => {
    expect(() => validateSendPayload({ ...validBase, to: { email: 'not-an-email' } })).toThrow();
  });

  it('rejects payload with no content (no html, text, or templateId)', () => {
    const { html: _html, ...noContent } = validBase;
    expect(() => validateSendPayload(noContent)).toThrow(/html, text, or templateId/);
  });

  it('accepts templateId as content', () => {
    const { html: _html, ...noHtml } = validBase;
    expect(() => validateSendPayload({ ...noHtml, templateId: 'd-abc123' })).not.toThrow();
  });

  it('rejects scheduledAt in the past', () => {
    const past = new Date(Date.now() - 60_000);
    expect(() => validateSendPayload({ ...validBase, scheduledAt: past })).toThrow();
  });

  it('rejects more than 10 attachments', () => {
    const attachments = Array.from({ length: 11 }, (_, i) => ({
      filename: `file${i}.pdf`,
      content: 'base64data',
      type: 'application/pdf',
    }));
    expect(() => validateSendPayload({ ...validBase, attachments })).toThrow();
  });
});

describe('validateBroadcastPayload', () => {
  const validBroadcast = {
    recipients: [
      { email: 'a@example.com' },
      { email: 'b@example.com' },
    ],
    subject: 'Announcement',
    text: 'Hello everyone',
  };

  it('accepts a valid broadcast payload', () => {
    expect(() => validateBroadcastPayload(validBroadcast)).not.toThrow();
  });

  it('rejects empty recipients array', () => {
    expect(() =>
      validateBroadcastPayload({ ...validBroadcast, recipients: [] })
    ).toThrow();
  });
});
