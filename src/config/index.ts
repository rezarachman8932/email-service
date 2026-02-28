import 'dotenv/config';

function required(key: string): string {
  const val = process.env[key];
  if (!val) throw new Error(`Missing required environment variable: ${key}`);
  return val;
}

function optional(key: string, fallback: string): string {
  return process.env[key] ?? fallback;
}

export const config = {
  port: parseInt(optional('PORT', '3000')),
  nodeEnv: optional('NODE_ENV', 'development'),
  isProduction: optional('NODE_ENV', 'development') === 'production',

  redis: {
    host: optional('REDIS_HOST', 'localhost'),
    port: parseInt(optional('REDIS_PORT', '6379')),
    password: process.env.REDIS_PASSWORD,
    maxRetriesPerRequest: null as null,
    retryStrategy: (times: number) => Math.min(times * 500, 10_000),
  },

  sendgrid: {
    apiKey: required('SENDGRID_API_KEY'),
    // In local dev this can be any string — signature verification can be skipped
    webhookSecret: optional('SENDGRID_WEBHOOK_SECRET', 'local-dev-secret'),
    defaultFrom: {
      email: required('DEFAULT_FROM_EMAIL'),
      name: optional('DEFAULT_FROM_NAME', 'No Reply'),
    },
  },

  database: {
    url: required('DATABASE_URL'),
    poolMin: parseInt(optional('DB_POOL_MIN', '2')),
    poolMax: parseInt(optional('DB_POOL_MAX', '10')),
  },

  queue: {
    name: 'email-queue',
    concurrency: parseInt(optional('WORKER_CONCURRENCY', '5')),
    attempts: parseInt(optional('JOB_ATTEMPTS', '5')),
    backoffDelay: parseInt(optional('BACKOFF_DELAY_MS', '5000')),
    rateLimitMax: parseInt(optional('RATE_LIMIT_MAX', '100')),
    rateLimitDuration: parseInt(optional('RATE_LIMIT_DURATION', '1000')),
  },

  auth: {
    apiSecretKey: required('API_SECRET_KEY'),
  },

  cors: {
    // Comma-separated list of allowed origins.
    // e.g. "https://app.example.com,https://admin.example.com"
    // Leave empty to allow all origins (fine for internal/private APIs).
    allowedOrigins: optional('CORS_ALLOWED_ORIGINS', '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },

  webhookSigningKey: required('WEBHOOK_SIGNING_KEY'),

  // !! LOCAL DEV ONLY !!
  // Set to "true" to bypass SendGrid webhook HMAC signature verification.
  // This lets you use the simulate-webhook script without a real SendGrid secret.
  // MUST be "false" in production.
  skipWebhookSignatureVerification:
    optional('SKIP_WEBHOOK_SIGNATURE_VERIFICATION', 'false') === 'true',
} as const;
