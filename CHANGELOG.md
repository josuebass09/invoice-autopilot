# Changelog

All notable changes to this project are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/)
and the project uses [Semantic Versioning](https://semver.org/).

## [0.1.0] - 2026-12-13

### Added

- Invoice workflow on Step Functions: Hacienda v4.4 XML parsing, Textract + agent extraction for scans,
  idempotent recording, GL and fraud agents in parallel on Claude (Amazon Bedrock), deterministic approval
  policy, human approval through a task token, quarantine for invalid documents.
- Approvals REST API with a Cognito authorizer and request validation.
- Transactional outbox (DynamoDB Streams, EventBridge Pipes, archived custom bus), payments through
  EventBridge Scheduler and SQS FIFO, analytics through Firehose, Glue and Athena, monthly Distributed Map close.
- Unit, CDK assertion and end-to-end tests; the end-to-end suite runs on AWS Emulator in CI.
- Agent evaluation on a labelled golden set, run on demand against Bedrock.
