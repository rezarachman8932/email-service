import pino from 'pino';
import { config } from '../config';

const logger = pino({
  level: config.isProduction ? 'info' : 'debug',
  // Pretty-print in development, structured JSON in production
  ...(config.isProduction
    ? {}
    : {
        transport: {
          target: 'pino-pretty',
          options: {
            colorize: true,
            translateTime: 'SYS:standard',
            ignore: 'pid,hostname',
          },
        },
      }),
  // Always include these fields in every log line
  base: {
    service: 'email-service',
    env: config.nodeEnv,
  },
  // Redact sensitive fields wherever they appear in logs
  redact: {
    paths: [
      'payload.bcc',
      '*.payload.bcc',
      'req.headers.authorization',
      'req.headers["x-api-key"]',
    ],
    censor: '[REDACTED]',
  },
});

export default logger;
