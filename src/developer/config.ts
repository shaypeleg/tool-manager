import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { chmod, mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { parseEnv } from 'node:util';
import { z } from 'zod';
import { parseCatalog } from '../catalog.ts';
import { additionalBillingTools, sampleClients, sampleInvoices } from './billing.ts';
import { deepFreeze } from '../domain.ts';

export type DeveloperCode = 'invalid_arguments' | 'missing_config' | 'invalid_config' | 'invalid_catalog'
  | 'missing_secret' | 'invalid_secret' | 'unknown_caller' | 'setup_incomplete' | 'initialization_failed'
  | 'service_start_failed' | 'shutdown_timeout';
export class DeveloperError extends Error {
  readonly code: DeveloperCode;
  constructor(code: DeveloperCode) { super(code); this.name = 'DeveloperError'; this.code = code; }
}
const secretRef = z.strictObject({ env: z.string().regex(/^[A-Z][A-Z0-9_]*$/) });
const httpsURL = z.string().refine(value => {
  try { const url = new URL(value); return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash; }
  catch { return false; }
});
const listener = z.strictObject({
  host: z.string().min(1), port: z.number().int().min(1).max(65535),
  certificateFile: z.string().min(1), privateKeyFile: z.string().min(1),
  allowedHosts: z.array(z.string().min(1)).min(1), allowedOrigins: z.array(httpsURL),
});
const reference = z.strictObject({ id: z.string().min(1), version: z.string().min(1) });
const profile = z.strictObject({
  name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]*$/),
  identity: z.strictObject({ id: z.string().min(1), policyContext: z.string().min(1), credentialContext: z.string().min(1) }),
  discoveryCredential: secretRef, allowedTools: z.array(reference), invoiceIds: z.array(z.string().min(1)), customerIds: z.array(z.string().min(1)).default([]),
});
const configSchema = z.strictObject({
  version: z.literal(1), catalogFile: z.string().min(1), discoveryUrl: httpsURL, fixturesUrl: httpsURL,
  listeners: z.strictObject({ discovery: listener, fixtures: listener }), callers: z.array(profile).min(1),
  providerCredential: secretRef,
  limits: z.strictObject({ timeoutMs: z.number().int().positive().max(300_000), maxResponseBytes: z.number().int().positive(), maxRequestBytes: z.number().int().positive().max(16_777_216) }),
  shutdownMs: z.number().int().positive().max(60_000),
});
export type DeveloperConfig = z.infer<typeof configSchema> & { catalog: ReturnType<typeof parseCatalog> };
export type CallerProfile = z.infer<typeof profile>;
export type ServiceRole = 'discovery' | 'fixtures';
export type SecretRef = z.infer<typeof secretRef>;

async function readJSON(file: string, maximum: number): Promise<unknown> {
  const metadata = await stat(file);
  if (!metadata.isFile() || metadata.size > maximum) throw new DeveloperError('invalid_config');
  const bytes = await readFile(file);
  if (bytes.length > maximum) throw new DeveloperError('invalid_config');
  return JSON.parse(bytes.toString('utf8')) as unknown;
}
export async function readDeveloperConfig(file = '.local/development.json'): Promise<DeveloperConfig> {
  try {
    const absolute = resolve(file);
    const config = configSchema.parse(await readJSON(absolute, 65_536));
    const base = dirname(absolute);
    config.catalogFile = resolve(base, config.catalogFile);
    for (const selected of Object.values(config.listeners)) {
      selected.certificateFile = resolve(base, selected.certificateFile);
      selected.privateKeyFile = resolve(base, selected.privateKeyFile);
    }
    const discovery = new URL(config.discoveryUrl);
    const fixtures = new URL(config.fixturesUrl);
    if (discovery.pathname !== '/discovery' || fixtures.pathname !== '/' || discovery.origin === fixtures.origin) throw new DeveloperError('invalid_config');
    config.fixturesUrl = fixtures.origin;
    for (const [role, url] of [['discovery', discovery], ['fixtures', fixtures]] as const) {
      const selected = config.listeners[role];
      if (Number(url.port || 443) !== selected.port || !selected.allowedHosts.includes(url.host)) throw new DeveloperError('invalid_config');
    }
    const names = new Set<string>();
    const identities = new Set<string>();
    const refs = new Set<string>([config.providerCredential.env]);
    for (const caller of config.callers) {
      if (names.has(caller.name) || identities.has(caller.identity.id) || refs.has(caller.discoveryCredential.env)) throw new DeveloperError('invalid_config');
      names.add(caller.name); identities.add(caller.identity.id); refs.add(caller.discoveryCredential.env);
    }
    let catalog: ReturnType<typeof parseCatalog>;
    try { catalog = parseCatalog(await readJSON(config.catalogFile, 1_048_576)); } catch { throw new DeveloperError('invalid_catalog'); }
    for (const tool of catalog.tools) {
      if (tool.credential.kind !== 'service' || new URL(tool.credential.audience).origin !== fixtures.origin) throw new DeveloperError('invalid_catalog');
      const endpoints = tool.target.protocol === 'mcp' ? [tool.target.endpoint]
        : [tool.target.manual, tool.target.callTemplate.url].filter((url): url is string => url !== undefined);
      if (endpoints.some(endpoint => new URL(endpoint).origin !== fixtures.origin)) throw new DeveloperError('invalid_catalog');
    }
    for (const caller of config.callers) for (const ref of caller.allowedTools) {
      if (!catalog.tools.some(tool => tool.id === ref.id && tool.version === ref.version)) throw new DeveloperError('invalid_config');
    }
    return deepFreeze({ ...config, catalog });
  } catch (error) {
    if (error instanceof DeveloperError) throw error;
    if (error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') throw new DeveloperError('missing_config');
    throw new DeveloperError('invalid_config');
  }
}
export function resolveSecret(ref: SecretRef, env: Readonly<NodeJS.ProcessEnv>): string {
  const value = env[ref.env];
  if (!value) throw new DeveloperError('missing_secret');
  if (value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) throw new DeveloperError('invalid_secret');
  try { new Headers({ authorization: `Bearer ${value}` }); } catch { throw new DeveloperError('invalid_secret'); }
  return value;
}
export function callerProfile(config: DeveloperConfig, name: string): CallerProfile {
  const caller = config.callers.find(caller => caller.name === name);
  if (!caller) throw new DeveloperError('unknown_caller');
  return caller;
}
export function discoveryPrincipals(config: DeveloperConfig, env: Readonly<NodeJS.ProcessEnv>): Map<string, string> {
  const principals = new Map<string, string>();
  for (const caller of config.callers) {
    const token = resolveSecret(caller.discoveryCredential, env);
    if (principals.has(token)) throw new DeveloperError('invalid_secret');
    principals.set(token, caller.identity.id);
  }
  return principals;
}
export function developmentTemplate(discoveryPort = 8443, fixturesPort = 8444): z.infer<typeof configSchema> {
  const tls = { certificateFile: './tls/certificate.pem', privateKeyFile: './tls/key.pem' };
  const makeListener = (port: number) => ({ host: '127.0.0.1', port, ...tls, allowedHosts: [`127.0.0.1:${port}`, `localhost:${port}`], allowedOrigins: [] });
  const allowedTools = [{ id: 'billing.lookup_invoice', version: '1.2' }, { id: 'billing.dispute_policy', version: '1.0' },
    ...additionalBillingTools.map(({ definition }) => ({ id: `billing.${definition.name}`, version: '1.0' }))];
  return configSchema.parse({
    version: 1, catalogFile: './catalog.json', discoveryUrl: `https://127.0.0.1:${discoveryPort}/discovery`, fixturesUrl: `https://127.0.0.1:${fixturesPort}`,
    listeners: { discovery: makeListener(discoveryPort), fixtures: makeListener(fixturesPort) },
    callers: ['alice', 'bob'].map(name => ({ name, identity: { id: name, policyContext: 'billing-v1', credentialContext: 'service-v1' },
      discoveryCredential: { env: `TOOL_MANAGER_${name.toUpperCase()}_TOKEN` }, allowedTools: structuredClone(allowedTools),
      invoiceIds: name === 'alice' ? sampleInvoices.map(invoice => invoice.invoice_id) : [], customerIds: name === 'alice' ? sampleClients.map(client => client.customer_id) : [] })),
    providerCredential: { env: 'TOOL_MANAGER_PROVIDER_TOKEN' },
    limits: { timeoutMs: 10_000, maxResponseBytes: 1_048_576, maxRequestBytes: 65_536 }, shutdownMs: 5000,
  });
}
export async function initializeDevelopment(directory = process.cwd(), discoveryPort = 8443, fixturesPort = 8444): Promise<'created' | 'preserved'> {
  const root = resolve(directory, '.local');
  const files = ['development.json', 'catalog.json', 'services.env', 'tls/certificate.pem', 'tls/key.pem'];
  try {
    let existing = false;
    try { existing = (await stat(root)).isDirectory(); } catch (error) { if (!(error !== null && typeof error === 'object' && 'code' in error && error.code === 'ENOENT')) throw error; }
    if (existing) {
      try {
        await Promise.all(files.map(file => stat(join(root, file))));
        const config = await readDeveloperConfig(join(root, 'development.json'));
        const env = parseEnv(await readFile(join(root, 'services.env'), 'utf8'));
        discoveryPrincipals(config, env);
        resolveSecret(config.providerCredential, env);
        return 'preserved';
      } catch { throw new DeveloperError('setup_incomplete'); }
    }
    const config = developmentTemplate(discoveryPort, fixturesPort);
    if (discoveryPort === fixturesPort) throw new DeveloperError('invalid_config');
    await mkdir(root, { mode: 0o700 });
    await mkdir(join(root, 'tls'), { mode: 0o700 });
    const result = spawnSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-sha256', '-days', '30',
      '-subj', '/CN=localhost', '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1', '-addext', 'basicConstraints=critical,CA:TRUE',
      '-keyout', join(root, 'tls/key.pem'), '-out', join(root, 'tls/certificate.pem')], { stdio: 'pipe' });
    if (result.status !== 0) throw new DeveloperError('initialization_failed');
    await chmod(join(root, 'tls/key.pem'), 0o600);
    await chmod(join(root, 'tls/certificate.pem'), 0o600);
    const template = await readFile(new URL('../../catalog/reviewed.json', import.meta.url), 'utf8');
    const catalog = parseCatalog(JSON.parse(template.replaceAll('https://fixture.invalid', config.fixturesUrl)));
    await writeFile(join(root, 'catalog.json'), JSON.stringify(catalog, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    await writeFile(join(root, 'development.json'), JSON.stringify(config, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    const values = { TOOL_MANAGER_ALICE_TOKEN: randomUUID(), TOOL_MANAGER_BOB_TOKEN: randomUUID(), TOOL_MANAGER_PROVIDER_TOKEN: randomUUID(), NODE_EXTRA_CA_CERTS: join(root, 'tls/certificate.pem') };
    await writeFile(join(root, 'services.env'), Object.entries(values).map(([key, value]) => `${key}=${JSON.stringify(value)}`).join('\n') + '\n', { mode: 0o600, flag: 'wx' });
    try { await writeFile(resolve(directory, '.env'), 'TOOL_MANAGER_BASE_URL=\nTOOL_MANAGER_MODEL=\nTOOL_MANAGER_API_KEY=\n', { mode: 0o600, flag: 'wx' }); }
    catch (error) { if (!(error !== null && typeof error === 'object' && 'code' in error && error.code === 'EEXIST')) throw error; }
    return 'created';
  } catch (error) { if (error instanceof DeveloperError) throw error; throw new DeveloperError('initialization_failed'); }
}
