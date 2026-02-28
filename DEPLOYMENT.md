# Deployment Guide

This guide covers two phases:

1. **[Local Development](#local-development)** — run everything on your machine, test the full flow without any AWS account needed
2. **[Production on AWS](#production-on-aws)** — deploy to ECS Fargate with API Gateway as the public endpoint

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────────────────┐
│ LOCAL DEV                                                       │
│                                                                 │
│  Your REST client (curl / Postman)                             │
│         │                                                       │
│         ▼                                                       │
│  localhost:3000 (Express API)                                   │
│         │                                                       │
│  simulate-webhook.ts script ──► /webhooks/sendgrid             │
│                                                                 │
│  Docker: Redis + PostgreSQL                                     │
└─────────────────────────────────────────────────────────────────┘

┌─────────────────────────────────────────────────────────────────┐
│ PRODUCTION (AWS)                                                │
│                                                                 │
│  Your clients / SendGrid Webhooks                              │
│         │                                                       │
│         ▼                                                       │
│  API Gateway (HTTP API)  ← public HTTPS URL                    │
│         │                                                       │
│         │ VPC Link (private)                                    │
│         ▼                                                       │
│  Internal ALB (private subnet)                                  │
│         │                                                       │
│         ▼                                                       │
│  ECS Fargate ──────────────► ElastiCache Redis (private)       │
│  (API + Worker tasks)                                           │
│         │                                                       │
│         ▼                                                       │
│  Aurora PostgreSQL Serverless (isolated subnet)                 │
└─────────────────────────────────────────────────────────────────┘
```

---

## Local Development

### Prerequisites

- Node.js 20+
- Docker Desktop
- A SendGrid account (free tier: 100 emails/day)

### Step 1 — Install dependencies

```bash
npm install
```

### Step 2 — Configure environment

```bash
cp .env.example .env
```

Edit `.env` — the minimum required values:

```bash
# Your real SendGrid API key
SENDGRID_API_KEY=SG.xxxxxxxxxxxx

# A verified sender address in your SendGrid account
DEFAULT_FROM_EMAIL=you@yourdomain.com

# Any strong string — this is your API authentication key
API_SECRET_KEY=my-local-secret-key

# Any string — used to sign internal webhooks
WEBHOOK_SIGNING_KEY=my-local-webhook-key

# IMPORTANT: keep this "true" for local dev
# It lets the simulate-webhook.ts script work without a real SendGrid signing secret
SKIP_WEBHOOK_SIGNATURE_VERIFICATION=true
```

Everything else can stay as the defaults in `.env.example`.

### Step 3 — Start infrastructure (Redis + PostgreSQL)

```bash
docker-compose up redis postgres -d
```

Verify they're running:
```bash
docker-compose ps
# Both should show "healthy"
```

### Step 4 — Run database migrations

```bash
npm run migrate
# Output: "Migrations completed successfully."
```

### Step 5 — Start the API server

Open **Terminal 1**:
```bash
npm run dev
# Output: Email service started {"port":3000,"env":"development"}
```

### Step 6 — Start the worker

Open **Terminal 2**:
```bash
npm run dev:worker
# Output: Email worker started {"concurrency":5,"queue":"email-queue"}
```

### Step 7 — Verify the service is healthy

```bash
curl http://localhost:3000/health
```

Expected:
```json
{
  "status": "ok",
  "checks": { "database": "ok", "redis": "ok" }
}
```

---

### Sending Your First Email (Local)

```bash
curl -X POST http://localhost:3000/api/email/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: my-local-secret-key" \
  -d '{
    "to": { "email": "your-real-inbox@gmail.com" },
    "subject": "Hello from my email service!",
    "html": "<h1>It works!</h1><p>Sent via local dev.</p>",
    "text": "It works! Sent via local dev."
  }'
```

Response `202 Accepted`:
```json
{
  "messageId": "550e8400-e29b-41d4-a716-446655440000",
  "status": "queued"
}
```

Copy the `messageId`. You'll use it in the next steps.

Watch **Terminal 2** (the worker) — you'll see the job being picked up and sent.

---

### Checking Email Status (Local)

```bash
# Replace <messageId> with the UUID you got above
curl http://localhost:3000/api/email/status/<messageId> \
  -H "x-api-key: my-local-secret-key"
```

At this point status will be `sent`. It won't advance to `delivered` until you simulate the webhook.

---

### Simulating SendGrid Webhook Events (Local)

This is the local replacement for ngrok. The script POSTs fake SendGrid events directly to your local server.

```bash
# Simulate "delivered" event
npx ts-node scripts/simulate-webhook.ts <messageId> delivered

# Simulate "opened" event
npx ts-node scripts/simulate-webhook.ts <messageId> opened

# Simulate "bounced" event
npx ts-node scripts/simulate-webhook.ts <messageId> bounced
```

Available events: `delivered`, `bounced`, `opened`, `clicked`, `deferred`, `spamreport`, `dropped`

After simulating, check status again — it will now show the updated status and a populated `events` array:
```bash
curl http://localhost:3000/api/email/status/<messageId> \
  -H "x-api-key: my-local-secret-key"
```

---

### Testing Broadcast (Local)

```bash
curl -X POST http://localhost:3000/api/email/broadcast \
  -H "Content-Type: application/json" \
  -H "x-api-key: my-local-secret-key" \
  -d '{
    "recipients": [
      { "email": "alice@example.com" },
      { "email": "bob@example.com" }
    ],
    "subject": "Broadcast test",
    "html": "<p>Each of you got a separate email!</p>"
  }'
```

### Testing Scheduled Email + Cancellation (Local)

```bash
# Schedule 10 minutes from now
curl -X POST http://localhost:3000/api/email/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: my-local-secret-key" \
  -d '{
    "to": { "email": "you@example.com" },
    "subject": "Scheduled test",
    "html": "<p>This was delayed!</p>",
    "scheduledAt": "2026-12-31T10:00:00Z"
  }'

# Cancel before it fires
curl -X DELETE http://localhost:3000/api/email/<messageId> \
  -H "x-api-key: my-local-secret-key"
```

### Testing Idempotency (Local)

Run the exact same command twice — you should get the same `messageId` back and only one email is sent:

```bash
curl -X POST http://localhost:3000/api/email/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: my-local-secret-key" \
  -d '{
    "to": { "email": "you@example.com" },
    "subject": "Idempotency test",
    "html": "<p>Only arrives once.</p>",
    "idempotencyKey": "order-456-confirmation"
  }'
# Run again → returns same messageId, no duplicate send
```

---

## Production on AWS

### Prerequisites

- AWS account with billing enabled
- AWS CLI v2 installed and configured (`aws configure`)
- Node.js 20+ (for CDK)
- Docker Desktop running

### Step 1 — Install CDK and infrastructure dependencies

```bash
# Install CDK globally
npm install -g aws-cdk

# Install infrastructure package dependencies
cd infrastructure
npm install
cd ..
```

### Step 2 — Bootstrap CDK in your AWS account

This only needs to be done once per AWS account/region:

```bash
cd infrastructure
cdk bootstrap aws://<YOUR_ACCOUNT_ID>/<YOUR_REGION>
# Example: cdk bootstrap aws://123456789012/ap-southeast-1
```

### Step 3 — Review the infrastructure before deploying

```bash
cd infrastructure
cdk synth
# Outputs the CloudFormation template — inspect it to understand what will be created
```

```bash
cdk diff
# Shows what will be created/changed vs current state
```

### Step 4 — Deploy the infrastructure

```bash
cd infrastructure
APP_ENV=production cdk deploy --all --require-approval never
```

This creates:
- VPC with public, private, and isolated subnets
- Internal ALB
- ECS Fargate cluster (API service + Worker service)
- ECR repository (for your Docker image)
- Aurora PostgreSQL Serverless v2
- ElastiCache Redis
- API Gateway HTTP API with VPC Link
- Secrets Manager secret
- CloudWatch log groups
- All IAM roles and security groups

**After deploy, you'll see outputs like:**
```
Outputs:
EmailService-production.ApiGatewayUrl     = https://abc123.execute-api.ap-southeast-1.amazonaws.com
EmailService-production.EcrRepositoryUri  = 123456789012.dkr.ecr.ap-southeast-1.amazonaws.com/email-service-production
EmailService-production.AppSecretsArn     = arn:aws:secretsmanager:ap-southeast-1:123456789012:secret:...
EmailService-production.SendGridWebhookUrl = https://abc123.execute-api.ap-southeast-1.amazonaws.com/webhooks/sendgrid
```

**Save these values** — you'll need them in the next steps.

### Step 5 — Fill in your secrets

The CDK created a Secrets Manager secret with placeholder values. Replace them with real values:

```bash
aws secretsmanager put-secret-value \
  --secret-id "email-service-production/secrets" \
  --secret-string '{
    "SENDGRID_API_KEY":        "SG.your-real-api-key",
    "SENDGRID_WEBHOOK_SECRET": "your-real-sendgrid-webhook-signing-secret",
    "API_SECRET_KEY":          "a-strong-random-secret-min-32-chars",
    "WEBHOOK_SIGNING_KEY":     "another-strong-random-secret",
    "DEFAULT_FROM_EMAIL":      "no-reply@yourdomain.com",
    "DEFAULT_FROM_NAME":       "Your App",
    "REDIS_PASSWORD":          "your-strong-redis-password"
  }'
```

> 💡 To generate strong secrets: `openssl rand -base64 32`

### Step 6 — Run database migrations on RDS

The easiest way is to run the migration from your local machine, connecting via the DATABASE_URL from Secrets Manager:

```bash
# Get the DB connection string
DB_URL=$(aws secretsmanager get-secret-value \
  --secret-id "email-service-production/db-credentials" \
  --query SecretString --output text | jq -r '.connectionStringUrl')

DATABASE_URL=$DB_URL npm run migrate
```

Alternatively, connect with a bastion host or AWS Session Manager if your DB is in a private subnet.

### Step 7 — Build and push your Docker image

```bash
# From the project root
export AWS_REGION=ap-southeast-1
export APP_ENV=production

./scripts/deploy.sh
```

This script:
1. Authenticates Docker with ECR
2. Builds the production Docker image
3. Pushes it to ECR with a git-based tag + `latest`
4. Forces a new ECS deployment for both API and Worker services
5. Waits for both services to stabilize

### Step 8 — Configure SendGrid Event Webhook

Now that the service is running publicly, configure SendGrid to send delivery events to it:

1. Go to **SendGrid → Settings → Mail Settings → Event Webhooks → Create**
2. Set the URL to the `SendGridWebhookUrl` from your CDK outputs:
   ```
   https://abc123.execute-api.ap-southeast-1.amazonaws.com/webhooks/sendgrid
   ```
3. Enable these events:
   - ✅ Delivered
   - ✅ Bounced
   - ✅ Opened
   - ✅ Clicked
   - ✅ Spam Report
   - ✅ Deferred
   - ✅ Dropped
4. Enable **Signed Event Webhook** — copy the signing secret
5. Update your secret in Secrets Manager:
   ```bash
   # Update just the webhook secret (merge with existing values)
   aws secretsmanager put-secret-value \
     --secret-id "email-service-production/secrets" \
     --secret-string "$(aws secretsmanager get-secret-value \
       --secret-id email-service-production/secrets \
       --query SecretString --output text \
       | jq '. + {"SENDGRID_WEBHOOK_SECRET": "YOUR_REAL_SIGNING_SECRET"}')"
   ```
6. Force a new ECS deployment to pick up the updated secret:
   ```bash
   ./scripts/deploy.sh
   ```

### Step 9 — Verify the production deployment

```bash
API_GW_URL="https://abc123.execute-api.ap-southeast-1.amazonaws.com"
API_KEY="your-api-secret-key"

# Health check
curl ${API_GW_URL}/health

# Send a test email
curl -X POST ${API_GW_URL}/api/email/send \
  -H "Content-Type: application/json" \
  -H "x-api-key: ${API_KEY}" \
  -d '{
    "to": { "email": "your@email.com" },
    "subject": "Production test",
    "html": "<h1>Production is live!</h1>"
  }'
```

---

## Ongoing Operations

### Deploying a new version

Every time you push a code change:
```bash
./scripts/deploy.sh
```

### Viewing logs

```bash
# API logs (last 30 minutes)
aws logs tail /ecs/email-service-production/api --since 30m --follow

# Worker logs
aws logs tail /ecs/email-service-production/worker --since 30m --follow
```

### Checking the email queue (BullMQ)

You can add the BullMQ Board dashboard locally by connecting to your Redis instance. For a quick check via CLI:

```bash
# See queue stats via Redis CLI (requires access to Redis)
redis-cli -h <REDIS_HOST> -p 6379 -a <REDIS_PASSWORD> INFO keyspace
```

### Scaling

Scale the worker horizontally when queue depth is high:
```bash
aws ecs update-service \
  --cluster email-service-production-cluster \
  --service email-service-production-worker \
  --desired-count 5
```

### Updating secrets

```bash
aws secretsmanager put-secret-value \
  --secret-id "email-service-production/secrets" \
  --secret-string '{...updated values...}'

# Then redeploy so ECS picks up the new secrets
./scripts/deploy.sh
```

### Tearing down (non-production)

```bash
cd infrastructure
APP_ENV=staging cdk destroy --all
```

> ⚠️ The production stack has `deletionProtection: true` on RDS. You must manually disable this in the AWS console before destroying.

---

## Cost Estimates (ap-southeast-1, ~1M emails/month)

| Resource | Spec | Est. Monthly Cost |
|---|---|---|
| ECS Fargate (API) | 2 tasks × 0.5 vCPU, 1GB | ~$20 |
| ECS Fargate (Worker) | 2 tasks × 0.5 vCPU, 1GB | ~$20 |
| Aurora Serverless v2 | 0.5–4 ACU | ~$30–60 |
| ElastiCache Redis | cache.t4g.micro | ~$15 |
| API Gateway HTTP API | ~1M requests | ~$1 |
| VPC NAT Gateway | 1 gateway | ~$35 |
| ECR Storage | minimal | ~$1 |
| **Total** | | **~$120–150/mo** |

SendGrid is billed separately (free up to 100/day; paid plans from ~$20/mo).
