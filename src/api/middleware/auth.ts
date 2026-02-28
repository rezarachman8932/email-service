import { Request, Response, NextFunction } from 'express';
import { config } from '../../config';

/**
 * Simple API key authentication.
 * In production, consider upgrading to JWT with short-lived tokens.
 * The key can be passed as:
 *   - Header: x-api-key: <key>
 *   - Header: Authorization: Bearer <key>
 */
export function authMiddleware(req: Request, res: Response, next: NextFunction): void {
  const apiKey =
    req.headers['x-api-key'] ??
    req.headers.authorization?.replace('Bearer ', '');

  if (!apiKey || apiKey !== config.auth.apiSecretKey) {
    res.status(401).json({ error: 'Unauthorized', message: 'Invalid or missing API key' });
    return;
  }

  next();
}
