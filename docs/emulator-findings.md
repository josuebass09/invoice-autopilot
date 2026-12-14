# AWS Emulator findings

Notes from deploying this stack to AWS Emulator v1.0.1224 (December 2026). Workarounds apply only with
`cdk deploy -c emulator=true` unless marked "kept".

| Area | What happens on the emulator | What this repo does |
|---|---|---|
| Lambda Node.js runtime | It's a Node-compatible runtime, not Node.js: no WHATWG stream globals, no `TextEncoder.prototype.encodeInto`, and `globalThis.awslambda` is frozen. AWS SDK v3 hits all three. | `emulator/runtime-compat.ts` is injected by esbuild (`--inject`), and `AWS_LAMBDA_NODEJS_NO_GLOBAL_AWSLAMBDA=1` is set. |
| Bedrock Runtime | Converse works over HTTP/1.1 only and returns synthetic, schema-valid tool calls (first enum value, minimum numbers). | The adapter uses `NodeHttpHandler` (kept: harmless on AWS). Model quality is measured by `npm run eval` on Bedrock. |
| HTTP API JWT authorizers | Routes behind a Cognito JWT authorizer never answer (open upstream issue). | REST API with a Cognito User Pools authorizer (kept, see ADR 3). |
| CloudFormation `Fn::Join` | A `DefinitionString` built with `Fn::Join` fails when the result is over ~8 KB ([aws/aws-emulator#498](https://github.com/aws/aws-emulator/issues/498)). | State machines are emitted as a `Definition` object (kept). |
| CloudFormation updates | Updates can fail where a create works: an API Gateway method whose request model has a generated name ([aws/aws-emulator#847](https://github.com/aws/aws-emulator/issues/847)), and auto-named FIFO queues. | The request model and the FIFO queues have explicit names (kept). Local runs start from an empty emulator: `npm run emulator:up`. |
| Cognito MFA (1.0.1233+) | A CloudFormation user pool with TOTP-only MFA (`EnabledMfas: [SOFTWARE_TOKEN_MFA]`, no SMS) fails to create: the handler sends `MfaConfiguration` to `CreateUserPool`, which AWS refuses without SMS. The same pool built with `CreateUserPool` + `SetUserPoolMfaConfig` works there. | MFA is off on the emulator only; the E2E flow never uses it. |
| S3 + EventBridge | CDK's `eventBridgeEnabled` custom resource makes the stack roll back. | The native `NotificationConfiguration.EventBridgeConfiguration` property (kept). |
| TLS-only bucket policies | Firehose and Athena writes are evaluated as non-TLS, so `aws:SecureTransport` deny statements block them (same root cause as [aws/aws-emulator#459](https://github.com/aws/aws-emulator/issues/459)). | The analytics buckets skip `enforceSSL` on the emulator only. |
| Fidelity it caught | SES sandbox (unverified recipients rejected), Textract rejecting a non-image, sync Lambda handlers returning `null`, and a month-end Distributed Map with no `ResultWriter` (CDK renders `resultWriterV2` only with the `@aws-cdk/aws-stepfunctions:useDistributedMapResultWriterV2` feature flag). | Fixed in the code. |
