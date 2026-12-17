import { createRuntime } from '../runtime.ts';
import type { RuntimeOptions } from '../runtime.ts';
import { callerProfile, resolveSecret } from './config.ts';
import type { DeveloperConfig } from './config.ts';
import { createToolManager, registryFile } from '../tool-manager.ts';
import { resolveHttpCredential } from '../utcp.ts';
import { sampleClients } from './billing.ts';
import { canonical } from '../domain.ts';

export function createDeveloperHost(config: DeveloperConfig, profileName: string, env: Readonly<NodeJS.ProcessEnv>,
  options: { utcpOnly?: boolean; fakeOnly?: boolean; discovery?: RuntimeOptions['discovery']; onActivity?: RuntimeOptions['onActivity'] } = {}) {
  const profile = callerProfile(config, profileName);
  const discoveryToken = options.discovery ? undefined : resolveSecret(profile.discoveryCredential, env);
  const manager = config.catalog.tools.some(tool => tool.target.protocol === 'utcp')
    ? createToolManager(config.catalog, registryFile({ ...process.env, ...env })) : undefined;
  const allowed = (candidate: { id: string; version: string }) => {
    const tool = (manager?.catalog() ?? config.catalog).tools.find(tool => tool.id === candidate.id && tool.version === candidate.version
      && tool.status === 'approved' && tool.visibility.includes(profile.identity.id));
    if (options.fakeOnly && (!tool || tool.credential.authentication || !config.catalog.tools.some(original =>
      original.target.protocol === 'utcp' && !original.credential.authentication && canonical(original) === canonical(tool)))) return false;
    return !!tool && (!options.utcpOnly || tool.target.protocol === 'utcp') && (profile.allowedTools.some(ref => ref.id === tool.id && ref.version === tool.version)
      || tool.target.protocol === 'utcp' && !config.catalog.tools.some(original => original.id === tool.id));
  };
  const runtime = createRuntime({
    discovery: options.discovery ?? { url: config.discoveryUrl, credential: async caller => caller.id === profile.identity.id ? discoveryToken : undefined },
    credentials: async (context, tool) => {
      if (context.caller.id !== profile.identity.id || tool.credential.kind !== 'service') return undefined;
      if (tool.credential.authentication) return resolveHttpCredential(tool.credential.authentication, env);
      return new URL(tool.credential.audience).origin === config.fixturesUrl ? resolveSecret(config.providerCredential, env) : undefined;
    },
    canSelect: async (_, candidate) => allowed(candidate),
    authorize: async (context, tool, args) => context.caller.id === profile.identity.id && allowed(tool)
      && (!!tool.credential.authentication || !['list_clients', 'list_invoices'].includes(tool.definition.name)
        || tool.definition.name === 'list_invoices' && args.customer_id !== 'all'
        || sampleClients.every(client => profile.customerIds.includes(client.customer_id)))
      && (!!tool.credential.authentication || !Object.hasOwn(tool.definition.inputSchema.properties ?? {}, 'invoice_id')
        || typeof args.invoice_id === 'string' && profile.invoiceIds.includes(args.invoice_id))
      && (!!tool.credential.authentication || !Object.hasOwn(tool.definition.inputSchema.properties ?? {}, 'customer_id')
        || tool.definition.name === 'list_invoices' && args.customer_id === 'all' && sampleClients.every(client => profile.customerIds.includes(client.customer_id))
        || typeof args.customer_id === 'string' && profile.customerIds.includes(args.customer_id)),
    limits: config.limits,
    ...(options.onActivity ? { onActivity: options.onActivity } : {}),
  });
  return { caller: profile.identity, runtime };
}
