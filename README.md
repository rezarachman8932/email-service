# 📧 Email Service

A production-ready email service built with **Node.js**, **TypeScript**, **BullMQ**, and **SendGrid**.

## Features

- ✅ Send email to one or many recipients
- ✅ Broadcast: same email → each recipient as a separate individual send (no address leakage)
- ✅ HTML, plain text, and SendGrid dynamic templates
- ✅ File attachments (inline and standard)
- ✅ Scheduled / delayed delivery
- ✅ Full delivery status tracking via SendGrid webhooks
- ✅ Automatic retries with exponential backoff (configurable)
- ✅ Suppression list (bounces, spam reports, unsubscribes are auto-suppressed)
- ✅ Idempotency keys to prevent duplicate sends
- ✅ Priority queues (high / normal / low)
- ✅ Rate limiting on both the API and the worker
- ✅ Graceful shutdown for API and worker
- ✅ Health check endpoint
- ✅ Structured JSON logging (pino)
- ✅ Docker + Docker Compose ready

---

## Architecture

```
Client
  │
  ▼
Express API  ──►  BullMQ Queue (Redis)  ──►  Worker  ──►  SendGrid
  │                                                            │
  │                                                    Webhook Events
  │                                                            │
  └──────────────────────────────────────►  PostgreSQL ◄───────┘
                                           (status + events)
```

---

## Quick Start (Local Development)

### 1. Prerequisites

- Node.js 20+
- Docker & Docker Compose

### 2. Clone and install

```bash
git clone <your-repo>
cd email-service
npm install
```

### 3. Configure environment

```bash
cp .env.example .env
```

Edit `.env` and fill in:
- `SENDGRID_API_KEY` — your SendGrid API key
- `SENDGRID_WEBHOOK_SECRET` — from your SendGrid webhook settings
- `DEFAULT_FROM_EMAIL` — your verified sender address
- `API_SECRET_KEY` — any strong random string (used to authenticate API calls)
- `WEBHOOK_SIGNING_KEY` — any strong random string

### 4. Start infrastructure (Redis + PostgreSQL)

```bash
docker-compose up redis postgres -d
```

### 5. Run database migrations

```bash
npm run migrate
```

### 6. Start the API server (dev mode with hot reload)

```bash
npm run dev
```

### 7. Start the worker (separate terminal)

```bash
npm run dev:worker
```

---

## Running with Docker (Full Stack)

```bash
cp .env.example .env   # fill in your values
docker-compose up --build
```

This starts the API, 2 worker replicas, Redis, and PostgreSQL.

---

## API Reference

All endpoints require the header:
```
x-api-key: <your API_SECRET_KEY>
```

Or alternatively:
```
Authorization: Bearer <your API_SECRET_KEY>
```

### Send Email

`POST /api/email/send`

Sends one email to one or many recipients (all in the same "To" field).

```json
{
  "to": { "email": "user@example.com", "name": "User" },
  "subject": "Welcome!",
  "html": "<h1>Hello!</h1>",
  "text": "Hello!",
  "from": { "email": "no-reply@yourdomain.com", "name": "Your App" },
  "attachments": [
    {
      "filename": "receipt.pdf",
      "content": "<base64-encoded-content>",
      "type": "application/pdf"
    }
  ],
  "priority": "high",
  "idempotencyKey": "order-123-welcome-email"
}
```

**Response `202 Accepted`:**
```json
{
  "messageId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "queued"
}
```

---

### Broadcast Email

`POST /api/email/broadcast`

Sends the same email to many recipients as **separate individual emails** (each recipient only sees their own address).

```json
{
  "recipients": [
    { "email": "alice@example.com" },
    { "email": "bob@example.com" },
    { "email": "carol@example.com" }
  ],
  "subject": "Product Update",
  "html": "<p>Here's what's new...</p>",
  "priority": "normal"
}
```

**Response `202 Accepted`:**
```json
{
  "messageIds": ["uuid-1", "uuid-2", "uuid-3"],
  "count": 3,
  "status": "queued"
}
```

---

### Get Email Status

`GET /api/email/status/:messageId`

```json
{
  "messageId": "550e8400-...",
  "status": "delivered",
  "sendgridMessageId": "abc123",
  "attempts": 1,
  "createdAt": "2024-01-01T10:00:00Z",
  "updatedAt": "2024-01-01T10:00:05Z",
  "events": [
    { "event": "sent",      "timestamp": "2024-01-01T10:00:01Z" },
    { "event": "delivered", "timestamp": "2024-01-01T10:00:04Z", "email": "user@example.com" }
  ]
}
```

**Possible statuses:** `queued` → `processing` → `sent` → `delivered` | `bounced` | `failed` | `deferred` | `opened` | `clicked` | `spam_report` | `cancelled`

---

### Cancel Scheduled Email

`DELETE /api/email/:messageId`

Only works for emails with a future `scheduledAt` date that haven't started processing yet.

```json
{ "messageId": "550e8400-...", "cancelled": true }
```

---

### Health Check

`GET /health` (no auth required)

```json
{
  "status": "ok",
  "timestamp": "2024-01-01T10:00:00Z",
  "checks": {
    "database": "ok",
    "redis": "ok"
  }
}
```

---

### SendGrid Webhooks

`POST /webhooks/sendgrid` — receives delivery events from SendGrid (delivered, bounced, opened, etc.)

`POST /webhooks/unsubscribe` — handles unsubscribe requests (body: `{ "email": "user@example.com" }`)

---

## Environment Variables

| Variable | Required | Default | Description |
|---|---|---|---|
| `PORT` | No | `3000` | API port |
| `NODE_ENV` | No | `development` | Environment |
| `REDIS_HOST` | No | `localhost` | Redis host |
| `REDIS_PORT` | No | `6379` | Redis port |
| `REDIS_PASSWORD` | No | — | Redis password |
| `SENDGRID_API_KEY` | **Yes** | — | SendGrid API key |
| `SENDGRID_WEBHOOK_SECRET` | **Yes** | — | SendGrid webhook signing secret |
| `DEFAULT_FROM_EMAIL` | **Yes** | — | Default sender email |
| `DEFAULT_FROM_NAME` | No | `No Reply` | Default sender name |
| `DATABASE_URL` | **Yes** | — | PostgreSQL connection string |
| `API_SECRET_KEY` | **Yes** | — | API authentication key |
| `WEBHOOK_SIGNING_KEY` | **Yes** | — | Webhook signing key |
| `WORKER_CONCURRENCY` | No | `5` | Parallel jobs per worker process |
| `JOB_ATTEMPTS` | No | `5` | Max retry attempts per job |
| `BACKOFF_DELAY_MS` | No | `5000` | Initial exponential backoff delay |
| `RATE_LIMIT_MAX` | No | `100` | Max SendGrid calls per window |
| `RATE_LIMIT_DURATION` | No | `1000` | Rate limit window in ms |

---

## Running Tests

```bash
npm test                # run all tests
npm run test:watch      # watch mode
npm run test:coverage   # with coverage report
```

---

## SendGrid Setup Checklist

1. Create an API key with **Mail Send** permissions
2. Verify your sender domain or email address
3. Set up the Event Webhook in SendGrid dashboard:
   - URL: `https://your-domain.com/webhooks/sendgrid`
   - Events to enable: Delivered, Bounced, Opened, Clicked, Spam Report, Deferred, Dropped
   - Enable **Signed Event Webhook** and copy the signing secret to `SENDGRID_WEBHOOK_SECRET`

---

## Project Structure

```
src/
├── api/
│   ├── middleware/
│   │   ├── auth.ts           # API key authentication
│   │   └── errorHandler.ts   # Global error handler
│   ├── routes/
│   │   ├── email.routes.ts   # /api/email/* endpoints
│   │   └── health.routes.ts  # /health endpoint
│   └── server.ts             # Express app setup + graceful shutdown
├── config/
│   └── index.ts              # Typed config from env vars
├── db/
│   ├── client.ts             # PostgreSQL pool
│   ├── emailMessage.model.ts # DB queries
│   └── migrate.ts            # Schema migrations
├── queue/
│   ├── email.producer.ts     # BullMQ job enqueuing
│   └── email.worker.ts       # BullMQ job processing
├── services/
│   ├── email.service.ts      # Business logic
│   └── sendgrid.service.ts   # SendGrid API wrapper
├── types/
│   └── email.types.ts        # TypeScript interfaces
├── utils/
│   └── logger.ts             # Pino structured logger
├── validators/
│   └── email.validator.ts    # Zod schemas
├── webhooks/
│   └── sendgrid.webhook.ts   # SendGrid event webhook handler
├── server.ts                 # API entrypoint
└── worker.ts                 # Worker entrypoint
```
