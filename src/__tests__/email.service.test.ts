// Mock all external dependencies before imports
jest.mock('../queue/email.producer', () => ({
  enqueueEmail: jest.fn().mockResolvedValue(undefined),
  enqueueBulkEmails: jest.fn().mockResolvedValue(undefined),
  emailQueue: {
    getJob: jest.fn(),
  },
}));

jest.mock('../db/emailMessage.model', () => ({
  saveEmailRecord: jest.fn().mockResolvedValue(undefined),
  getEmailRecord: jest.fn(),
  findByIdempotencyKey: jest.fn().mockResolvedValue(null),
  updateEmailStatus: jest.fn().mockResolvedValue(undefined),
}));

import { EmailService } from '../services/email.service';
import * as producer from '../queue/email.producer';
import * as model from '../db/emailMessage.model';

const emailService = new EmailService();

describe('EmailService.send', () => {
  beforeEach(() => jest.clearAllMocks());

  it('enqueues a valid email and returns a messageId', async () => {
    const result = await emailService.send({
      to: { email: 'test@example.com' },
      subject: 'Test',
      html: '<p>Test</p>',
    });

    expect(result.status).toBe('queued');
    expect(typeof result.messageId).toBe('string');
    expect(result.messageId).toHaveLength(36); // UUID length
    expect(producer.enqueueEmail).toHaveBeenCalledTimes(1);
    expect(model.saveEmailRecord).toHaveBeenCalledTimes(1);
  });

  it('returns existing messageId when idempotency key already exists', async () => {
    (model.findByIdempotencyKey as jest.Mock).mockResolvedValueOnce({
      messageId: 'existing-uuid',
    });

    const result = await emailService.send({
      to: { email: 'test@example.com' },
      subject: 'Test',
      html: '<p>Test</p>',
      idempotencyKey: 'my-unique-key',
    });

    expect(result.messageId).toBe('existing-uuid');
    expect(producer.enqueueEmail).not.toHaveBeenCalled();
  });

  it('throws on invalid payload', async () => {
    await expect(
      emailService.send({ to: { email: 'bad-email' }, subject: 'x', html: 'x' })
    ).rejects.toThrow();
  });
});

describe('EmailService.broadcast', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates a separate job for each recipient', async () => {
    const result = await emailService.broadcast({
      recipients: [
        { email: 'a@example.com' },
        { email: 'b@example.com' },
        { email: 'c@example.com' },
      ],
      subject: 'Announcement',
      text: 'Hello!',
    });

    expect(result.count).toBe(3);
    expect(result.messageIds).toHaveLength(3);
    expect(producer.enqueueBulkEmails).toHaveBeenCalledTimes(1);
    expect(model.saveEmailRecord).toHaveBeenCalledTimes(3);
  });
});

describe('EmailService.cancel', () => {
  beforeEach(() => jest.clearAllMocks());

  it('cancels a delayed job', async () => {
    const mockJob = {
      getState: jest.fn().mockResolvedValue('delayed'),
      remove: jest.fn().mockResolvedValue(undefined),
    };
    (producer.emailQueue.getJob as jest.Mock).mockResolvedValueOnce(mockJob);

    const result = await emailService.cancel('some-message-id');

    expect(result).toBe(true);
    expect(mockJob.remove).toHaveBeenCalled();
    expect(model.updateEmailStatus).toHaveBeenCalledWith('some-message-id', 'cancelled');
  });

  it('returns false if job is not found', async () => {
    (producer.emailQueue.getJob as jest.Mock).mockResolvedValueOnce(null);
    const result = await emailService.cancel('missing-id');
    expect(result).toBe(false);
  });

  it('returns false if job is already processing', async () => {
    const mockJob = { getState: jest.fn().mockResolvedValue('active') };
    (producer.emailQueue.getJob as jest.Mock).mockResolvedValueOnce(mockJob);
    const result = await emailService.cancel('active-job-id');
    expect(result).toBe(false);
  });
});
