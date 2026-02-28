import { Router, Request, Response } from 'express';
import { checkDbConnection } from '../../db/client';
import Redis from 'ioredis';
import { config } from '../../config';
import logger from '../../utils/logger';

const router = Router();

const redisClient = new Redis(config.redis);

router.get('/health', async (_req: Request, res: Response) => {
  const checks = await Promise.allSettled([
    checkDbConnection(),
    redisClient.ping(),
  ]);

  const dbOk = checks[0].status === 'fulfilled' && checks[0].value === true;
  const redisOk = checks[1].status === 'fulfilled' && checks[1].value === 'PONG';

  const healthy = dbOk && redisOk;
  const status = healthy ? 200 : 503;

  const body = {
    status: healthy ? 'ok' : 'degraded',
    timestamp: new Date().toISOString(),
    checks: {
      database: dbOk ? 'ok' : 'fail',
      redis: redisOk ? 'ok' : 'fail',
    },
  };

  if (!healthy) {
    logger.warn(body, 'Health check failed');
  }

  res.status(status).json(body);
});

export default router;
