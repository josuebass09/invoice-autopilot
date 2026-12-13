# 1. Step Functions orchestrates the agents; code makes the decision

## Context

Each invoice needs a GL account, a fraud check and an approve/escalate decision. One option is a single
autonomous agent with tools that decides everything. Another is a fixed workflow that calls narrow agents.

## Decision

A Step Functions Standard workflow owns the control flow. Each agent (GL classifier, fraud screen,
document extractor) does one job and answers through one tool call validated against a zod schema.
A plain function (`src/domain/decision.ts`) turns their proposals into a route. Anything missing or
invalid (an agent error, an unverified scan, an unknown currency) routes to a human.

## Consequences

- Every decision is reproducible from the execution history and testable without a model.
- The model can't approve a payment, invent an account or change the threshold, whatever a document says.
- Retries, timeouts, the 3-day human wait and parallelism come from Step Functions, not custom code.
- Less flexible than a free-form agent; new behaviour means a new state or a new agent, on purpose.
