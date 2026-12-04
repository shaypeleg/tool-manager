import { createRuntime } from '../runtime.ts';
import { callerProfile, resolveSecret } from './config.ts';
import type { DeveloperConfig } from './config.ts';

export function createDeveloperHost(config: DeveloperConfig, profileName: string, env: Readonly<NodeJS.ProcessEnv>) {
  const profile = callerProfile(config, profileName);
  const discoveryToken = resolveSecret(profile.discoveryCredential, env);
  const runtime = createRuntime({
    discovery: { url: config.discoveryUrl, credential: async caller => caller.id === profile.identity.id ? discoveryToken : undefined },
    credentials: async (context, tool) => context.caller.id === profile.identity.id && tool.credential.kind === 'service'
      && new URL(tool.credential.audience).origin === config.fixturesUrl ? resolveSecret(config.providerCredential, env) : undefined,
    canSelect: async (_, candidate) => profile.allowedTools.some(ref => ref.id === candidate.id && ref.version === candidate.version),
    authorize: async (context, tool, args) => context.caller.id === profile.identity.id && profile.allowedTools.some(ref => ref.id === tool.id && ref.version === tool.version)
      && (tool.id !== 'billing.lookup_invoice' || typeof args.invoice_id === 'string' && profile.invoiceIds.includes(args.invoice_id)),
    limits: config.limits,
  });
  return { caller: profile.identity, runtime };
}
