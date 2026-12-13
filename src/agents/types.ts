export type AgentFailure = { ok: false; error: string };

export type GlClassification = { ok: true; account: string; confidence: number; rationale: string } | AgentFailure;
export type FraudScreenResult = { ok: true; risk: number; signals: string[] } | AgentFailure;
