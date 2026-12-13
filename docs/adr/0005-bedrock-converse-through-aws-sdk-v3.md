# 5. Claude on Bedrock through the Converse API (AWS SDK for JavaScript v3)

## Context

The agents call Claude. Options: the Anthropic SDK (first-party API or its Bedrock client) or Amazon
Bedrock's Converse API through the AWS SDK.

## Decision

Bedrock Converse through AWS SDK v3, behind a `ModelPort` interface.

## Consequences

- One SDK, one auth model (IAM roles, scoped to the configured model or inference profile) and no API keys.
- Runs on AWS Emulator, which emulates Bedrock Runtime.
- Current Claude models reject forced tool choice and sampling parameters, so the adapter offers the tool with
  `auto`, names it in the system prompt and validates the result; a missing or invalid call is a failed
  (fail-safe) agent result, and throttling is rethrown so Step Functions retries it.
- Swapping providers means one new `ModelPort` implementation.
