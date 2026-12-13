# 3. REST API with a Cognito authorizer for approvals

## Context

Approvers resume a paused workflow through an API. HTTP APIs are cheaper and simpler; REST APIs have
request models and validators, WAF and usage plans.

## Decision

A REST API with a Cognito User Pools authorizer and a request validator on the body. Self sign-up is off,
passwords need 12+ characters and TOTP MFA is available.

## Consequences

- Malformed bodies are rejected at the edge (400) before any Lambda runs.
- WAF and throttling can be added per stage.
- It also runs on AWS Emulator, where HTTP API JWT authorizers don't serve requests yet (an open issue upstream).
