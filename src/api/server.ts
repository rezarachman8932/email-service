import express from 'express';
import helmet from 'helmet';
import cors from 'cors';
import compression from 'compression';
import rateLimit from 'express-rate-limit';
import pinoHttp from 'pino-http';
import { config } from '../config';
import emailRoutes from './routes/email.routes';
import healthRoutes from './routes/health.routes';
import webhookRoutes from '../webhooks/sendgrid.webhook';
import { errorHandler } from './middleware/errorHandler';
import logger from '../utils/logger';

export function createApp(): express.Application {
  const app = express();

  // ── Trust proxy ───────────────────────────────────────────────────────────
  // REQUIRED when running behind API Gateway + ALB.
  // Without this, express-rate-limit sees the ALB IP (not the real client IP),
  // and req.ip will be wrong. The value "1" means trust one hop of proxies.
  app.set('trust proxy', 1);

  // ── Security headers ──────────────────────────────────────────────────────
  app.use(helmet());

  // ── CORS ──────────────────────────────────────────────────────────────────
  const allowedOrigins = config.cors.allowedOrigins;
  app.use(
    cors({
      origin: allowedOrigins.length > 0 ? allowedOrigins : '*',
      methods: ['GET', 'POST', 'DELETE', 'OPTIONS'],
      allowedHeaders: ['Content-Type', 'x-api-key', 'Authorization'],
    })
  );

  // ── Compression ───────────────────────────────────────────────────────────
  app.use(compression());

  // ── HTTP request logging ─────────────────────────────────────────────────
  app.use(
    pinoHttp({
      logger,
      autoLogging: {
        ignore: (req) => req.url === '/health',
      },
    })
  );

  // ── Body parsing ──────────────────────────────────────────────────────────
  // Webhook route needs raw body for HMAC signature verification.
  // All other routes get normal JSON parsing.
  app.use((req, res, next) => {
    if (req.path.startsWith('/webhooks')) {
      next();
    } else {
      express.json({ limit: '10mb' })(req, res, next);
    }
  });

  // ── Global rate limiting ──────────────────────────────────────────────────
  app.use(
    '/api',
    rateLimit({
      windowMs: 60 * 1000,
      max: 300,
      standardHeaders: true,
      legacyHeaders: false,
      message: { error: 'Too many requests, please slow down.' },
    })
  );

  // ── Routes ────────────────────────────────────────────────────────────────
  app.use('/',          healthRoutes);
  app.use('/api/email', emailRoutes);
  app.use('/',          webhookRoutes);

  // ── 404 handler ───────────────────────────────────────────────────────────
  app.use((_req, res) => {
    res.status(404).json({ error: 'Not Found' });
  });

  // ── Global error handler ──────────────────────────────────────────────────
  app.use(errorHandler);

  return app;
}

export async function startServer(): Promise<void> {
  const app = createApp();

  const server = app.listen(config.port, () => {
    logger.info({ port: config.port, env: config.nodeEnv }, 'Email service started');
  });

  // ── Graceful shutdown ─────────────────────────────────────────────────────
  const shutdown = (signal: string) => {
    logger.info({ signal }, 'Shutdown signal received');
    server.close(async () => {
      logger.info('HTTP server closed');
      const { db } = await import('../db/client');
      await db.end();
      logger.info('Database pool closed');
      process.exit(0);
    });

    setTimeout(() => {
      logger.error('Forced shutdown after timeout');
      process.exit(1);
    }, 30_000);
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT',  () => shutdown('SIGINT'));
}
