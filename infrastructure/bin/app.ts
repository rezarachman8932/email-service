#!/usr/bin/env node
import 'source-map-support/register';
import * as cdk from 'aws-cdk-lib';
import { EmailServiceStack } from '../lib/email-service-stack';

const app = new cdk.App();

// Pull stack config from CDK context or environment variables
const awsAccountId = process.env.CDK_DEFAULT_ACCOUNT!;
const awsRegion    = process.env.CDK_DEFAULT_REGION ?? 'ap-southeast-1';
const appEnv       = process.env.APP_ENV ?? 'production';

new EmailServiceStack(app, `EmailService-${appEnv}`, {
  env: {
    account: awsAccountId,
    region:  awsRegion,
  },
  appEnv,
  description: `Email Service — ${appEnv} environment`,
});
