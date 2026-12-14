# 4. Test the deployed system on AWS Emulator

## Context

Unit and CDK assertion tests don't prove that S3 events reach Step Functions, that the stream reaches the
pipe or that a schedule fires into the queue. Testing in a real account is slow, costs money and needs credentials in CI.

## Decision

Every PR deploys the full stack to [AWS Emulator](https://github.com/aws/aws-emulator) (AWS's local emulator)
and runs `test/e2e/flow.e2e.ts`, which only talks to the AWS APIs. Differences are handled only when deploying
there (`-c emulator=true`) and listed in `docs/emulator-findings.md`.

## Consequences

- A full deploy plus 19 end-to-end checks take about two minutes, with no AWS account.
- Running it found real bugs before any deploy to AWS: a non-async Lambda handler whose result was dropped,
  an SQS FIFO group ID with spaces, scanned files Textract can't read failing the workflow instead of being quarantined,
  and a month-end close that never wrote its results to S3 (a CDK feature flag was missing).
- The emulator doesn't run real models, enforce IAM like AWS or receive email; those are covered by the
  Bedrock evals, CDK assertion tests and a deploy to a real account.
