import { createRuntime } from '../src/runtime.ts';
import type { RuntimeOptions } from '../src/runtime.ts';
import type { Caller } from '../src/domain.ts';
import type { startFixture } from './fixture.ts';

export const alice: Caller = { id: 'alice', policyContext: 'billing-v1', credentialContext: 'service-v1' };
export const bob: Caller = { id: 'bob', policyContext: 'billing-v1', credentialContext: 'service-v1' };
export function fixtureRuntime(fixture: Awaited<ReturnType<typeof startFixture>>, overrides: Partial<RuntimeOptions> = {}) {
  return createRuntime({
    discovery: { url: `${fixture.origin}/discovery`, credential: async caller => caller.id === 'alice' ? fixture.tokens.alice : fixture.tokens.bob },
    credentials: async () => fixture.tokens.service,
    canSelect: async () => true,
    authorize: async (context, tool, args) => (!['billing.lookup_invoice', 'billing.invoice_details', 'billing.payment_history'].includes(tool.id)
      || context.caller.id === 'alice' && args.invoice_id === '123')
      && (!['billing.list_invoices', 'billing.account_balance'].includes(tool.id) || context.caller.id === 'alice' && args.customer_id === '456'),
    ...overrides,
  });
}
