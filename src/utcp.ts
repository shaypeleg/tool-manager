import { createHash } from 'node:crypto';
import { z } from 'zod';
import { authentication, httpTemplate, https, parseCatalog } from './catalog.ts';
import { canonical, fail } from './domain.ts';
import type { ApprovedTool, Definition, HttpAuthentication, HttpCallTemplate } from './domain.ts';
import { fetchJson } from './network.ts';

export const identifier = z.string().min(1).max(120).regex(/^[a-zA-Z][a-zA-Z0-9_.-]*$/);
const objectSchema = z.record(z.string(), z.unknown()).refine(value => value.type === 'object');
export const realRegistration = z.strictObject({
  action: z.literal('add-http'), revision: z.number().int().nonnegative(), id: identifier, name: identifier,
  description: z.string().trim().min(1).max(4000), url: https, method: z.enum(['GET', 'POST']),
  inputSchema: objectSchema, outputSchema: objectSchema, bodyField: z.string().min(1).max(120).optional(),
  authentication, visibility: z.array(z.string().min(1).max(120)).min(1).max(100),
});
export const manualRequest = z.strictObject({ url: https, authentication });
export const manualRegistration = manualRequest.extend({ action: z.literal('add-manual'), revision: z.number().int().nonnegative(),
  id: identifier, name: identifier, fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  visibility: z.array(z.string().min(1).max(120)).min(1).max(100) });
const manualTool = z.object({ name: identifier, description: z.string().min(1).max(4000),
  inputs: objectSchema, outputs: objectSchema, tool_call_template: z.preprocess(value => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).filter(([key, item]) => item !== null
      || !['auth', 'headers', 'body_field', 'header_fields', 'name'].includes(key)));
  }, httpTemplate) });

export function parseManualTool(input: unknown): { definition: Definition; template: HttpCallTemplate } {
  const tool = manualTool.parse(input);
  return { definition: { name: tool.name, description: tool.description,
    inputSchema: { ...tool.inputs, additionalProperties: tool.inputs.additionalProperties ?? false }, outputSchema: tool.outputs },
    template: tool.tool_call_template };
}

export function resolveHttpCredential(auth: HttpAuthentication, env: Readonly<NodeJS.ProcessEnv>): string {
  if (auth.type === 'none') return '';
  const secret = env[auth.env];
  if (!secret || /[\r\n]/.test(secret)) fail('setup_required');
  return secret;
}

function templateAuthentication(template: HttpCallTemplate, fallback: HttpAuthentication): HttpAuthentication {
  if (!template.auth) return fallback;
  const env = template.auth.api_key.match(/\$\{([^}]+)\}/)![1]!;
  return template.auth.var_name.toLowerCase() === 'authorization' && template.auth.api_key.startsWith('Bearer ')
    ? { type: 'bearer', env } : { type: 'api_key', env, header: template.auth.var_name };
}

export function httpTool(input: z.infer<typeof realRegistration>): ApprovedTool {
  return parseCatalog({ revision: 1, tools: [{ id: input.id, version: '1.0', status: 'approved', visibility: input.visibility,
    credential: { kind: 'service', audience: `${new URL(input.url).origin}/`, authentication: input.authentication },
    definition: { name: input.name, description: input.description,
      inputSchema: { ...input.inputSchema, additionalProperties: input.inputSchema.additionalProperties ?? false }, outputSchema: input.outputSchema },
    target: { protocol: 'utcp', callTemplate: { call_template_type: 'http', http_method: input.method, url: input.url,
      ...(input.bodyField ? { body_field: input.bodyField } : {}) } },
  }] }).tools[0]!;
}

export async function loadManual(url: string, auth: HttpAuthentication, env: Readonly<NodeJS.ProcessEnv>) {
  // Import only reads the manual. It never invokes any of its tool endpoints.
  const secret = resolveHttpCredential(auth, env);
  const value = await fetchJson(url, secret, undefined, auth);
  if (secret && JSON.stringify(value).includes(secret)) fail('invalid_result');
  const manual = z.object({ manual_version: z.string(), utcp_version: z.string(), tools: z.array(z.unknown()).max(200) }).parse(value);
  const tools: Array<{ tool: ApprovedTool; fingerprint: string }> = [];
  const unsupported: Array<{ name: string; reason: string }> = [];
  const names = new Set<string>();
  for (const raw of manual.tools) {
    const name = raw && typeof raw === 'object' && 'name' in raw && typeof raw.name === 'string' ? raw.name.slice(0, 120) : 'Unnamed tool';
    try {
      if (names.has(name)) throw new Error('duplicate_name');
      names.add(name);
      const { definition, template } = parseManualTool(raw);
      const tool = parseCatalog({ revision: 1, tools: [{ id: definition.name, version: '1.0', status: 'approved', visibility: ['preview'],
        credential: { kind: 'service', audience: `${new URL(template.url).origin}/`, authentication: templateAuthentication(template, auth) },
        definition, target: { protocol: 'utcp', manual: url, manualAuthentication: auth, callTemplate: template },
      }] }).tools[0]!;
      const fingerprint = createHash('sha256').update(canonical([tool.definition, tool.target, tool.credential])).digest('hex');
      tools.push({ tool, fingerprint });
    } catch { unsupported.push({ name, reason: 'Requires an unsupported method, authentication, schema or template. Use same-origin HTTPS, GET/POST, JSON and environment references for header credentials. A private manual and its tool must share one credential configuration.' }); }
  }
  return { tools, unsupported };
}
