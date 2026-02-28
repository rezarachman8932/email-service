/**
 * Simple migration runner — run with: npm run migrate
 * For production, consider using a proper migration tool like Flyway or node-pg-migrate.
 */
import 'dotenv/config';
import { Pool } from 'pg';
import { config } from '../config';
import logger from '../utils/logger';

const SCHEMA = `
-- ─── Email Messages ─────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS email_messages (
  id                  SERIAL PRIMARY KEY,
  message_id          UUID NOT NULL UNIQUE,
  status              VARCHAR(20) NOT NULL DEFAULT 'queued',
  payload             JSONB NOT NULL,
  sendgrid_message_id VARCHAR(255),
  error_message       TEXT,
  attempts            INTEGER NOT NULL DEFAULT 0,
  idempotency_key     VARCHAR(255) UNIQUE,
  created_at          TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at          TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Email Events ────────────────────────────────────────────────────────────
CREATE TABLE IF NOT EXISTS email_events (
  id           SERIAL PRIMARY KEY,
  message_id   UUID NOT NULL REFERENCES email_messages(message_id) ON DELETE CASCADE,
  event        VARCHAR(30) NOT NULL,
  recipient    VARCHAR(255),
  reason       TEXT,
  raw          JSONB,
  occurred_at  TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Suppression List (bounced / unsubscribed) ───────────────────────────────
CREATE TABLE IF NOT EXISTS email_suppressions (
  id         SERIAL PRIMARY KEY,
  email      VARCHAR(255) NOT NULL UNIQUE,
  reason     VARCHAR(50) NOT NULL,  -- 'bounce', 'spam_report', 'unsubscribe'
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- ─── Indexes ─────────────────────────────────────────────────────────────────
CREATE INDEX IF NOT EXISTS idx_email_messages_status     ON email_messages(status);
CREATE INDEX IF NOT EXISTS idx_email_messages_created_at ON email_messages(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_email_events_message_id   ON email_events(message_id);
CREATE INDEX IF NOT EXISTS idx_email_suppressions_email  ON email_suppressions(email);

-- ─── Auto-update updated_at ──────────────────────────────────────────────────
CREATE OR REPLACE FUNCTION update_updated_at_column()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ language 'plpgsql';

DROP TRIGGER IF EXISTS update_email_messages_updated_at ON email_messages;
CREATE TRIGGER update_email_messages_updated_at
  BEFORE UPDATE ON email_messages
  FOR EACH ROW EXECUTE FUNCTION update_updated_at_column();
`;

async function migrate(): Promise<void> {
  const pool = new Pool({ connectionString: config.database.url });
  logger.info('Running database migrations...');
  try {
    await pool.query(SCHEMA);
    logger.info('Migrations completed successfully.');
  } catch (err) {
    logger.error({ err }, 'Migration failed');
    process.exit(1);
  } finally {
    await pool.end();
  }
}

migrate();
