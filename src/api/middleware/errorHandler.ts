import { Request, Response, NextFunction } from 'express';
import { ZodError } from 'zod';
import logger from '../../utils/logger';

export function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  _next: NextFunction
): void {
  // ── Zod validation errors ─────────────────────────────────────────────────
  if (err instanceof ZodError) {
    res.status(400).json({
      error: 'Validation Error',
      details: err.errors.map((e) => ({
        field: e.path.join('.'),
        message: e.message,
      })),
    });
    return;
  }

  // ── Generic errors ────────────────────────────────────────────────────────
  const status = (err as { status?: number }).status ?? 500;
  const message =
    err instanceof Error ? err.message : 'An unexpected error occurred';

  if (status >= 500) {
    logger.error({ err, path: req.path, method: req.method }, 'Unhandled server error');
  }

  res.status(status).json({
    error: status >= 500 ? 'Internal Server Error' : message,
    ...(process.env.NODE_ENV !== 'production' && { stack: (err as Error).stack }),
  });
}
