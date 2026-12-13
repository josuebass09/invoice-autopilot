#!/usr/bin/env node
import { App } from 'aws-cdk-lib';
import { InvoiceAutopilotStack } from '../lib/invoice-autopilot-stack';

const app = new App();
const ctx = (key: string): string | undefined => app.node.tryGetContext(key);

new InvoiceAutopilotStack(app, 'InvoiceAutopilot', {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
  modelId: ctx('modelId') ?? 'anthropic.claude-opus-5-5',
  senderEmail: ctx('senderEmail') ?? 'ap@example.com',
  approverEmail: ctx('approverEmail') ?? 'approver@example.com',
  alarmEmail: ctx('alarmEmail'),
});
