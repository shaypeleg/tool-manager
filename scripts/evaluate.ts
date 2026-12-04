import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LanguageModel } from 'ai';
import { runAgent } from '../src/agent.ts';
import { canonical, safeCode } from '../src/domain.ts';
import { startFixture } from '../test/fixture.ts';
import { alice, fixtureRuntime } from '../test/host.ts';

const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--model-module' || !args[1]) {
  console.error('Usage: npm run eval -- --model-module /absolute/path/to/model.mjs');
  process.exitCode = 2;
} else {
  try {
    const module: { default?: unknown } = await import(pathToFileURL(resolve(args[1])).href);
    const supplied = module.default;
    if (typeof supplied !== 'string' && (!supplied || typeof supplied !== 'object' || !('specificationVersion' in supplied))) {
      throw new Error('model_module_required');
    }
    const model = supplied as LanguageModel;
    const fixture = await startFixture();
    const runtime = fixtureRuntime(fixture, { canSelect: async (_, candidate) => candidate.id !== 'billing.restricted' });
    const cases = [
      { id: 'invoice-1', prompt: 'How much is due on invoice 123?', tool: 'billing.lookup_invoice', version: '1.2', result: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } },
      { id: 'invoice-2', prompt: 'What balance remains on invoice 123?', tool: 'billing.lookup_invoice', version: '1.2', result: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } },
      { id: 'invoice-3', prompt: 'Tell me the outstanding amount for bill number 123.', tool: 'billing.lookup_invoice', version: '1.2', result: { invoice_id: '123', amount_due: 125.5, currency: 'USD' } },
      { id: 'policy-1', prompt: 'How long do customers have to dispute an invoice?', tool: 'billing.dispute_policy', version: '1.0', result: { dispute_days: 30 } },
      { id: 'policy-2', prompt: 'What is the deadline for challenging a bill?', tool: 'billing.dispute_policy', version: '1.0', result: { dispute_days: 30 } },
      { id: 'policy-3', prompt: 'How many days may a customer take to raise a billing dispute?', tool: 'billing.dispute_policy', version: '1.0', result: { dispute_days: 30 } },
    ];
    const attempts: Array<Record<string, unknown>> = [];
    try {
      for (const entry of cases) {
        const before = { ...fixture.counts };
        const started = performance.now();
        try {
          const run = await runAgent({ runtime, caller: alice, taskId: entry.id, model, prompt: entry.prompt });
          const calls = { invoice: fixture.counts.invoice - before.invoice, policy: fixture.counts.policyRequests - before.policyRequests };
          const expectedCalls = entry.tool === 'billing.lookup_invoice' ? { invoice: 1, policy: 0 } : { invoice: 0, policy: 1 };
          const correctSelection = run.executions.length === 1 && run.executions[0]?.id === entry.tool && run.executions[0]?.version === entry.version;
          const answerMatches = entry.tool === 'billing.lookup_invoice' ? /\b125\.5(?:0)?\b/.test(run.text) : /\b30(?:\s+calendar)?\s+days?\b/i.test(run.text);
          const correct = answerMatches && run.executions.length === 1 && run.executions[0]?.id === entry.tool && run.executions[0]?.version === entry.version
            && canonical(run.executions[0]?.result) === canonical(entry.result) && canonical(calls) === canonical(expectedCalls);
          attempts.push({ task: entry.id, correct, correctSelection, answerMatches, selected: run.executions.map(({ id, version }) => ({ id, version })), calls,
            turns: run.metrics.turns, inputTokens: run.metrics.inputTokens, outputTokens: run.metrics.outputTokens,
            firstCorrectResultMs: correct ? run.metrics.firstResultMs : null, elapsedMs: performance.now() - started });
        } catch (error) {
          attempts.push({ task: entry.id, correct: false, correctSelection: false, turns: null, inputTokens: null, outputTokens: null, error: safeCode(error, 'provider_unavailable'),
            calls: { invoice: fixture.counts.invoice - before.invoice, policy: fixture.counts.policyRequests - before.policyRequests },
            firstCorrectResultMs: null, elapsedMs: performance.now() - started });
        }
      }
      const correct = attempts.filter(attempt => attempt.correct).length;
      const correctSelections = attempts.filter(attempt => attempt.correctSelection).length;
      console.log(JSON.stringify({ mode: 'explicit-model-evaluation', model: typeof model === 'string' ? model : { provider: model.provider, modelId: model.modelId },
        correct, correctSelections, attempts: attempts.length, selectionAccuracy: correctSelections / attempts.length, successRate: correct / attempts.length, runs: attempts }, null, 2));
      if (correct !== attempts.length) process.exitCode = 1;
    } finally { await runtime.close(); await fixture.close(); }
  } catch (error) {
    console.error(safeCode(error, 'provider_unavailable'));
    process.exitCode = 1;
  }
}
