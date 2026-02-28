import { Router, Request, Response, NextFunction } from 'express';
import { EmailService } from '../../services/email.service';
import { authMiddleware } from '../middleware/auth';

const router = Router();
const emailService = new EmailService();

// All email routes require authentication
router.use(authMiddleware);

// ─── POST /api/email/send ─────────────────────────────────────────────────────
// Send one email to one or many recipients (included in the same "To" field)
router.post('/send', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await emailService.send(req.body);
    // 202 Accepted: the job is queued, NOT necessarily sent yet
    res.status(202).json(result);
  } catch (err) {
    next(err);
  }
});

// ─── POST /api/email/broadcast ────────────────────────────────────────────────
// Send the same email to many recipients as separate individual emails.
// Each recipient only sees their own address — no address leakage.
router.post('/broadcast', async (req: Request, res: Response, next: NextFunction) => {
  try {
    const result = await emailService.broadcast(req.body);
    res.status(202).json(result);
  } catch (err) {
    next(err);
  }
});

// ─── GET /api/email/status/:messageId ────────────────────────────────────────
// Get the current delivery status and full event history for an email
router.get(
  '/status/:messageId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const record = await emailService.getStatus(req.params.messageId);
      if (!record) {
        res.status(404).json({ error: 'Not Found', message: 'Message not found' });
        return;
      }
      res.json(record);
    } catch (err) {
      next(err);
    }
  }
);

// ─── DELETE /api/email/:messageId ────────────────────────────────────────────
// Cancel a scheduled (delayed) email before it is processed
router.delete(
  '/:messageId',
  async (req: Request, res: Response, next: NextFunction) => {
    try {
      const cancelled = await emailService.cancel(req.params.messageId);
      if (!cancelled) {
        res.status(400).json({
          error: 'Cannot Cancel',
          message: 'Email is already processing, completed, or not found',
        });
        return;
      }
      res.json({ messageId: req.params.messageId, cancelled: true });
    } catch (err) {
      next(err);
    }
  }
);

export default router;
