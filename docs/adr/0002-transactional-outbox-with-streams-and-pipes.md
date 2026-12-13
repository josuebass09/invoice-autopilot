# 2. Transactional outbox with DynamoDB Streams and EventBridge Pipes

## Context

When an invoice is approved, payments and analytics must hear about it. Writing the status and then
publishing an event from the same code can lose the event (or publish one for a write that failed).

## Decision

The status change in DynamoDB is the source of truth. The table stream feeds an EventBridge Pipe that
filters `MODIFY` records whose status became `APPROVED`, enriches them into an `InvoiceApproved` domain
event with a small Lambda, and puts it on a custom bus. The bus is archived for a year so events can be replayed.

## Consequences

- No dual write: if the status changed, the event is published (at least once).
- Consumers must be idempotent: the payment schedule uses the invoice ID as its name and ignores
  `ConflictException`, and the payment Lambda only moves `APPROVED -> PAID` with a condition expression.
- Adding a consumer is a new rule on the bus; producers don't change.
