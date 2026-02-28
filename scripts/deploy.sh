#!/usr/bin/env bash
# deploy.sh — Build the Docker image, push to ECR, and force a new ECS deployment.
#
# Usage:
#   ./scripts/deploy.sh
#
# Prerequisites:
#   - AWS CLI configured (aws configure)
#   - Docker running
#   - CDK stack deployed at least once (cdk deploy)
#   - Required env vars set (see below)

set -euo pipefail

# ─── Config ────────────────────────────────────────────────────────────────────

AWS_REGION="${AWS_REGION:-ap-southeast-1}"
AWS_ACCOUNT_ID=$(aws sts get-caller-identity --query Account --output text)
APP_ENV="${APP_ENV:-production}"
PREFIX="email-service-${APP_ENV}"

ECR_REPO="${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com/${PREFIX}"
IMAGE_TAG="${IMAGE_TAG:-$(git rev-parse --short HEAD 2>/dev/null || echo 'latest')}"
ECS_CLUSTER="${PREFIX}-cluster"
API_SERVICE="${PREFIX}-api"
WORKER_SERVICE="${PREFIX}-worker"

echo ""
echo "════════════════════════════════════════════════════"
echo "  Email Service Deployment"
echo "  Environment : ${APP_ENV}"
echo "  Region      : ${AWS_REGION}"
echo "  Image tag   : ${IMAGE_TAG}"
echo "  ECR repo    : ${ECR_REPO}"
echo "════════════════════════════════════════════════════"
echo ""

# ─── Step 1: Authenticate Docker with ECR ──────────────────────────────────────
echo "▶ Authenticating with ECR..."
aws ecr get-login-password --region "${AWS_REGION}" \
  | docker login --username AWS --password-stdin "${AWS_ACCOUNT_ID}.dkr.ecr.${AWS_REGION}.amazonaws.com"

# ─── Step 2: Build the Docker image ────────────────────────────────────────────
echo "▶ Building Docker image..."
# Build from the project root (one level up from scripts/)
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(dirname "${SCRIPT_DIR}")"

docker build \
  --target production \
  --tag "${ECR_REPO}:${IMAGE_TAG}" \
  --tag "${ECR_REPO}:latest" \
  "${PROJECT_ROOT}"

# ─── Step 3: Push to ECR ────────────────────────────────────────────────────────
echo "▶ Pushing image to ECR..."
docker push "${ECR_REPO}:${IMAGE_TAG}"
docker push "${ECR_REPO}:latest"
echo "  ✅ Image pushed: ${ECR_REPO}:${IMAGE_TAG}"

# ─── Step 4: Force new ECS deployments ─────────────────────────────────────────
echo "▶ Deploying to ECS..."

aws ecs update-service \
  --cluster "${ECS_CLUSTER}" \
  --service "${API_SERVICE}" \
  --force-new-deployment \
  --region "${AWS_REGION}" \
  --output json | jq -r '.service.serviceName + " → deployment triggered"'

aws ecs update-service \
  --cluster "${ECS_CLUSTER}" \
  --service "${WORKER_SERVICE}" \
  --force-new-deployment \
  --region "${AWS_REGION}" \
  --output json | jq -r '.service.serviceName + " → deployment triggered"'

# ─── Step 5: Wait for services to stabilize ─────────────────────────────────────
echo "▶ Waiting for services to stabilize (this may take a few minutes)..."

aws ecs wait services-stable \
  --cluster "${ECS_CLUSTER}" \
  --services "${API_SERVICE}" "${WORKER_SERVICE}" \
  --region "${AWS_REGION}"

echo ""
echo "════════════════════════════════════════════════════"
echo "  ✅ Deployment complete!"
echo ""
echo "  API Gateway URL:"
aws cloudformation describe-stacks \
  --stack-name "EmailService-${APP_ENV}" \
  --region "${AWS_REGION}" \
  --query "Stacks[0].Outputs[?OutputKey=='ApiGatewayUrl'].OutputValue" \
  --output text
echo "════════════════════════════════════════════════════"
echo ""
