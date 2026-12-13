/**
 * Offline evaluation of the GL classifier and the fraud screen against a labelled golden set,
 * using the same agent code and Bedrock adapter as production.
 *
 *   MODEL_ID=anthropic.claude-opus-5-5 AWS_REGION=us-east-1 npm run eval
 *
 * Calls Amazon Bedrock (costs money). Against AWS Emulator it only checks the harness:
 * the emulator returns synthetic, schema-valid answers, so the scores are meaningless there.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { classifyGlAccount } from '../src/agents/gl-classifier';
import { screenForFraud } from '../src/agents/fraud-screen';
import { BedrockConverseModel } from '../src/agents/model';
import { DEFAULT_POLICY } from '../src/domain/decision';
import type { Invoice } from '../src/domain/invoice';

interface Case {
  id: string; supplier: string; taxId: string; currency?: 'CRC' | 'USD'; total: number;
  lines: [string, number][]; expect: { account: string; fraud: 'low' | 'high' };
}

const MIN_GL_ACCURACY = Number(process.env.MIN_GL_ACCURACY ?? 0.85);
const MIN_FRAUD_RECALL = Number(process.env.MIN_FRAUD_RECALL ?? 1);
const MAX_FRAUD_FALSE_POSITIVE_RATE = Number(process.env.MAX_FRAUD_FALSE_POSITIVE_RATE ?? 0.2);

const cases = JSON.parse(readFileSync(new URL('./golden-set.json', `file://${__dirname}/`), 'utf8')) as Case[];
const model = new BedrockConverseModel(process.env.MODEL_ID ?? 'anthropic.claude-opus-5-5');

const toInvoice = (c: Case): Invoice => ({
  invoiceId: c.id, source: 'hacienda-xml', documentKey: `evals/${c.id}`, supplier: { name: c.supplier, taxId: c.taxId },
  issuedAt: '2026-12-01T12:00:00Z', currency: c.currency ?? 'CRC', total: c.total, totalTax: 0, creditDays: 0,
  lines: c.lines.map(([description, amount]) => ({ description, amount })), verified: true,
});

async function evaluate(c: Case) {
  const started = Date.now();
  const invoice = toInvoice(c);
  const [gl, fraud] = await Promise.all([classifyGlAccount(model, invoice), screenForFraud(model, invoice)]);
  const flagged = fraud.ok && fraud.risk >= DEFAULT_POLICY.maxAutoApproveRisk;
  return {
    id: c.id,
    expected: c.expect,
    gl: gl.ok ? { account: gl.account, confidence: gl.confidence } : { error: gl.error },
    fraud: fraud.ok ? { risk: fraud.risk, signals: fraud.signals } : { error: fraud.error },
    glCorrect: gl.ok && gl.account === c.expect.account,
    fraudCorrect: c.expect.fraud === 'high' ? flagged : fraud.ok && !flagged,
    ms: Date.now() - started,
  };
}

async function main() {
  if (process.env.AWS_ENDPOINT_URL) console.warn('AWS_ENDPOINT_URL is set: running against an emulator, scores are not meaningful.\n');
  const results = [];
  for (let i = 0; i < cases.length; i += 4) results.push(...(await Promise.all(cases.slice(i, i + 4).map(evaluate))));

  const high = results.filter((r) => r.expected.fraud === 'high');
  const low = results.filter((r) => r.expected.fraud === 'low');
  const summary = {
    model: process.env.MODEL_ID ?? 'anthropic.claude-opus-5-5',
    cases: results.length,
    glAccuracy: results.filter((r) => r.glCorrect).length / results.length,
    fraudRecall: high.filter((r) => r.fraudCorrect).length / high.length,
    fraudFalsePositiveRate: low.filter((r) => !r.fraudCorrect).length / low.length,
    invalidOutputs: results.filter((r) => 'error' in r.gl || 'error' in r.fraud).length,
    p50Ms: results.map((r) => r.ms).sort((a, b) => a - b)[Math.floor(results.length / 2)],
  };

  console.log('| case | expected account | got | conf | fraud (exp) | risk |');
  console.log('|---|---|---|---|---|---|');
  for (const r of results) {
    const gl = 'account' in r.gl ? `${r.glCorrect ? '✅' : '❌'} ${r.gl.account}` : `⚠️ ${r.gl.error}`;
    const risk = 'risk' in r.fraud ? `${r.fraudCorrect ? '✅' : '❌'} ${r.fraud.risk}` : `⚠️ ${r.fraud.error}`;
    console.log(`| ${r.id} | ${r.expected.account} | ${gl} | ${'confidence' in r.gl ? r.gl.confidence : '-'} | ${r.expected.fraud} | ${risk} |`);
  }
  console.log(`\n${JSON.stringify(summary, null, 2)}`);

  mkdirSync('evals/results', { recursive: true });
  writeFileSync(`evals/results/${new Date().toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify({ summary, results }, null, 2));

  const pass = summary.glAccuracy >= MIN_GL_ACCURACY && summary.fraudRecall >= MIN_FRAUD_RECALL && summary.fraudFalsePositiveRate <= MAX_FRAUD_FALSE_POSITIVE_RATE;
  console.log(pass ? '\nPASS' : `\nFAIL (gates: GL accuracy >= ${MIN_GL_ACCURACY}, fraud recall >= ${MIN_FRAUD_RECALL}, false positives <= ${MAX_FRAUD_FALSE_POSITIVE_RATE})`);
  process.exit(pass ? 0 : 1);
}

main().catch((error) => { console.error(error); process.exit(1); });
