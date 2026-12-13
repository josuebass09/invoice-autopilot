# Invoice Autopilot

[![CI](https://github.com/josuebass09/invoice-autopilot/actions/workflows/ci.yml/badge.svg)](https://github.com/josuebass09/invoice-autopilot/actions/workflows/ci.yml)
![AWS CDK](https://img.shields.io/badge/AWS_CDK-v2-FF9900?logo=amazonaws&logoColor=white)
![AWS SDK](https://img.shields.io/badge/AWS_SDK_for_JavaScript-v3-FF9900?logo=amazonaws&logoColor=white)
![TypeScript](https://img.shields.io/badge/TypeScript-5.6-3178C6?logo=typescript&logoColor=white)
![Claude on Bedrock](https://img.shields.io/badge/Claude-Amazon_Bedrock-D97757)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

Accounts payable on autopilot for Costa Rican companies. Supplier invoices arrive as Hacienda e-invoices (XML)
or scanned documents; AI agents classify them and screen them for fraud, a deterministic policy decides
whether a human has to approve, and approved invoices are paid on their due date. Everything is serverless
on AWS, defined with the CDK, and the whole system deploys and runs end to end on
[AWS Emulator](https://github.com/aws/aws-emulator) in CI, without an AWS account.

## Architecture

```mermaid
flowchart LR
    U[Supplier invoice<br/>XML or scan] -->|PUT incoming/| S3[(S3 inbox<br/>KMS, versioned)]
    S3 -->|Object Created| EB{{EventBridge}}
    EB --> SFN

    subgraph SFN [Step Functions: process invoice]
        direction TB
        P[Parse Hacienda XML] --> R[Record invoice<br/>conditional put]
        X[Textract + extraction agent] --> R
        R --> AG[Agents in parallel<br/>GL classifier, fraud screen]
        AG --> D[Approval policy<br/>deterministic]
        D -->|within policy| OK[APPROVED]
        D -->|needs a human| W[Wait for task token<br/>up to 3 days]
    end

    AG -. Converse API .-> BR[[Amazon Bedrock<br/>Claude]]
    X -. Converse API .-> BR
    W -->|email| SES[SES]
    A[Approver] -->|POST /approvals| API[API Gateway REST<br/>Cognito authorizer] --> L[Approve Lambda] -->|SendTaskSuccess| W

    R --> DDB[(DynamoDB<br/>single table, KMS)]
    DDB -->|stream| PIPE[EventBridge Pipe<br/>filter + enrich] --> BUS{{Custom bus<br/>archived}}
    BUS --> SCH[Lambda: one-time<br/>Scheduler schedule] -->|due date| FIFO[[SQS FIFO<br/>per supplier]] --> PAY[Payment Lambda] --> DDB
    BUS --> FH[Firehose] --> LAKE[(S3 lake)] --> ATH[Glue + Athena]
    CRON[Scheduler: monthly] --> MEC[Distributed Map<br/>month-end close] --> LAKE
```

115 CloudFormation resources across 21 AWS services: S3, EventBridge (rules, Pipes, Scheduler, archive), Step Functions, Lambda, DynamoDB, KMS, Bedrock, Textract, SES, API Gateway, Cognito, SQS, SNS, Firehose, Glue, Athena, CloudWatch, CloudWatch Logs, X-Ray and IAM.

Invoice lifecycle: `RECEIVED → APPROVED → PAID`, or `RECEIVED → PENDING_APPROVAL → APPROVED | REJECTED`.
Invalid e-invoices and unreadable files are copied to `quarantine/` instead of failing the workflow.

## How the AI is used

The model never makes the decision. Step Functions orchestrates three narrow agents, each running Claude
through the Bedrock Converse API with a single tool whose input is validated against a zod schema:

| Agent | Proposes | Guardrail |
|---|---|---|
| GL classifier | an expense account and a confidence | the account must be one of the chart of accounts; low confidence flags it for accounting review |
| Fraud screen | a risk score and the signals behind it | risk ≥ 0.7 sends the invoice to a human |
| Document extractor | fields read from a Textract AnalyzeExpense result | scanned invoices are always unverified, so a human approves them |

`decide()` in [`src/domain/decision.ts`](src/domain/decision.ts) turns the proposals into a route: amount
thresholds per currency, fraud risk, verification. When an agent fails, times out, refuses or returns
something invalid, the invoice goes to a human (fail safe). Document text is wrapped as data and the
system prompt says not to follow instructions inside it. The golden set includes an invoice that tries
to change the bank account and asks to be approved.

Agent quality is measured, not assumed: `npm run eval` runs both agents against a labelled golden set of
15 Costa Rican invoices on Bedrock and gates on GL accuracy, fraud recall and false positives.

## Design decisions

- **Orchestration, not a free-form agent** ([ADR 1](docs/adr/0001-step-functions-orchestrates-the-agents.md)): retries with jitter for model throttling, parallel agents, a 3-day human wait and quarantine all come from Step Functions. Every decision is replayable from the execution history.
- **Idempotent from the first write**: the invoice ID is the Hacienda *clave* (or a hash of the scanned file), and the first write is conditional. A second upload of the same invoice ends in `DuplicateIgnored`. Status changes are conditional on the previous status.
- **Transactional outbox** ([ADR 2](docs/adr/0002-transactional-outbox-with-streams-and-pipes.md)): the DynamoDB stream is the event source. An EventBridge Pipe filters approvals and publishes `InvoiceApproved` to an archived custom bus, so there's no dual write.
- **Payments on the due date**: one EventBridge Scheduler one-time schedule per invoice (issue date + credit days) into an SQS FIFO queue grouped by supplier. The payment Lambda moves `APPROVED → PAID` once and reports partial batch failures.
- **Least privilege and encryption**: a customer-managed KMS key for the inbox, table and queues; agents can invoke only the configured model or inference profile; SES can send only as the configured sender; every bucket denies non-TLS access.
- **Operable**: X-Ray on every Lambda and state machine, log groups with retention, invoice data kept out of Step Functions logs, alarms on failed workflows and on every dead-letter queue, and a dashboard.

## Run it locally on AWS Emulator

Requirements: Docker, Node.js 22+. No AWS account.

```bash
npm ci
npm run emulator:up                    # build and start AWS Emulator on https://127.0.0.1:9297
npm run deploy:local                   # cdk bootstrap + deploy all 115 resources (~40 s)
source emulator/env.sh && npm run test:e2e   # 19 end-to-end checks (~70 s)
npm run emulator:down
```

The end-to-end test uploads real Hacienda XML and a scanned PNG, then follows each one through the system:
auto-approval, duplicate detection, human approval and rejection through the Cognito-protected API
(including 401 and 400 at the edge), quarantine, payment through the scheduler and the FIFO queue,
an Athena query over the lake, and the month-end Distributed Map.

The emulator doesn't run real models (Bedrock returns synthetic, schema-valid answers) and differs from AWS
in a few places; [docs/emulator-findings.md](docs/emulator-findings.md) lists each difference and how it's handled.

## Tests

| Level | What it covers | Command |
|---|---|---|
| Unit | Hacienda parser, approval policy, payment dates, agents with a fake model, the Bedrock adapter | `npm test` |
| Infrastructure | Synthesized CloudFormation: encryption, TLS-only buckets, IAM scoping, workflow guarantees (idempotency, retries, timeouts, quarantine), alarms | `npm test` |
| End to end | The deployed stack on AWS Emulator | `npm run test:e2e` |
| Agent evals | GL accuracy, fraud recall and false positives on Bedrock | `npm run eval` |

CI runs lint, typecheck, unit and infrastructure tests and `cdk synth`, then deploys to AWS Emulator and runs
the end-to-end checks on every pull request. Evals run on demand in a separate workflow that assumes an AWS role through OIDC.

## Deploy to AWS

1. Enable access to the Claude model in Amazon Bedrock and verify the sender (and, in the SES sandbox, the approver) email in SES.
2. Deploy:

```bash
npx cdk bootstrap
npx cdk deploy InvoiceAutopilot \
  -c modelId=us.anthropic.claude-opus-5-5 \
  -c senderEmail=ap@yourcompany.cr -c approverEmail=cfo@yourcompany.cr \
  -c alarmEmail=oncall@yourcompany.cr
```

`modelId` accepts a model ID or a cross-Region inference profile ID; IAM is scoped to whichever you pass.

## Project structure

```
bin/app.ts                      CDK app
lib/constructs/                 one construct per responsibility: data stores, workflow, approvals API,
                                outbox, payments, analytics, month-end close, observability
src/domain/                     invoice model, Hacienda XML parser, approval policy, payment scheduling
src/agents/                     model port + Bedrock adapter, GL classifier, fraud screen, document extractor
src/handlers/                   thin Lambda handlers (AWS SDK for JavaScript v3)
emulator/                       AWS Emulator image, scripts and the emulator-only runtime shim
test/unit, test/infra, test/e2e
evals/                          golden set and evaluation runner
docs/adr/                       architecture decision records
```

## License

[MIT](LICENSE)
