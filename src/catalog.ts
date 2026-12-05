import { Ajv } from 'ajv';
import { z } from 'zod';
import { canonical, fail } from './domain.ts';
import type { ApprovedTool, Catalog, JsonSchema } from './domain.ts';

export const https = z.string().max(4000).refine(value => {
  try {
    const authority = value.match(/^https:\/\/([^/?#]*)/)?.[1];
    if (!authority || /[{}]/.test(authority)) return false;
    const url = new URL(value.replace(/\{[a-zA-Z_][a-zA-Z0-9_]*\}/g, 'value'));
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch { return false; }
});
const schema = z.record(z.string(), z.unknown()).refine(value => value.type === 'object');
const definition = z.strictObject({ name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]*$/),
  description: z.string().min(1), inputSchema: schema, outputSchema: schema });
const environment = z.string().regex(/^[A-Z_][A-Z0-9_]*$/).max(120);
export const safeHeader = z.string().regex(/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/).max(100)
  .refine(value => !/^(host|cookie|set-cookie|content-length|transfer-encoding|connection|proxy-.*|sec-.*)$/i.test(value));
export const authentication = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('none') }),
  z.strictObject({ type: z.literal('bearer'), env: environment }),
  z.strictObject({ type: z.literal('api_key'), env: environment, header: safeHeader }),
]);
export const httpTemplate = z.strictObject({ call_template_type: z.literal('http'), http_method: z.enum(['GET', 'POST']), url: https,
  name: z.string().min(1).max(120).optional(),
  content_type: z.literal('application/json').optional(), body_field: z.string().min(1).max(120).optional(),
  header_fields: z.array(safeHeader).max(40).optional(),
  headers: z.record(safeHeader, z.string().max(2000).refine(value => !/[\r\n]|\$\{/.test(value)))
    .refine(value => Object.keys(value).every(key => !/authorization|token|key|secret/i.test(key))).optional(),
  auth: z.strictObject({ auth_type: z.literal('api_key'), api_key: z.string().regex(/^(Bearer )?\$\{[A-Z_][A-Z0-9_]*\}$/),
    var_name: safeHeader, location: z.literal('header') }).optional(),
});
const entry = z.strictObject({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]*$/), version: z.string().min(1),
  status: z.enum(['approved', 'retired']), visibility: z.array(z.string().min(1)).min(1),
  credential: z.strictObject({ kind: z.enum(['user', 'service']), audience: https, authentication: authentication.optional() }),
  definition,
  target: z.discriminatedUnion('protocol', [
    z.strictObject({ protocol: z.literal('mcp'), endpoint: https }),
    z.strictObject({ protocol: z.literal('utcp'), manual: https.optional(), manualAuthentication: authentication.optional(), callTemplate: httpTemplate }),
  ]),
});
export const ajv = new Ajv({ strict: true, allErrors: false, coerceTypes: false, useDefaults: false, removeAdditional: false });
export function validator(schema: JsonSchema) {
  try { return ajv.compile(schema); } catch { return fail('invalid_catalog'); }
}
export function parseCatalog(input: unknown): Catalog {
  try {
    const catalog = z.strictObject({ revision: z.number().int().positive(), tools: z.array(entry) }).parse(input);
    const keys = new Set<string>();
    for (const tool of catalog.tools) {
      const key = canonical([tool.id, tool.version]);
      if (keys.has(key) || tool.definition.inputSchema.additionalProperties !== false) fail('invalid_catalog');
      keys.add(key);
      validator(tool.definition.inputSchema);
      validator(tool.definition.outputSchema);
      const audience = new URL(tool.credential.audience);
      if (audience.href !== `${audience.origin}/`) fail('invalid_catalog');
      const endpoints = tool.target.protocol === 'mcp' ? [tool.target.endpoint]
        : [tool.target.manual, tool.target.callTemplate.url].filter((url): url is string => url !== undefined);
      if (endpoints.some(url => new URL(url).origin !== audience.origin)) fail('invalid_catalog');
      if (tool.target.protocol === 'utcp') {
        const properties = tool.definition.inputSchema.properties as Record<string, unknown> | undefined;
        for (const match of tool.target.callTemplate.url.matchAll(/\{([^}]+)\}/g)) {
          if (!match[1] || !properties || !Object.hasOwn(properties, match[1])) fail('invalid_catalog');
        }
        const template = tool.target.callTemplate;
        const manualAuth = tool.target.manualAuthentication;
        if (manualAuth && (!tool.target.manual || manualAuth.type !== 'none'
          && canonical(manualAuth) !== canonical(tool.credential.authentication))) fail('invalid_catalog');
        if (template.body_field && (template.http_method !== 'POST' || !Object.hasOwn(properties ?? {}, template.body_field))) fail('invalid_catalog');
        if (template.header_fields?.some(key => !Object.hasOwn(properties ?? {}, key) || /authorization|token|key|secret/i.test(key))) fail('invalid_catalog');
        if (template.headers && Object.keys(template.headers).some(key => tool.credential.authentication?.type === 'api_key'
          && key.toLowerCase() === tool.credential.authentication.header.toLowerCase())) fail('invalid_catalog');
      }
    }
    return catalog;
  } catch { return fail('invalid_catalog'); }
}
export function visibleTool(catalog: Catalog, principal: string, id: string, version: string): ApprovedTool {
  const tool = catalog.tools.find(tool => tool.id === id && tool.version === version && tool.visibility.includes(principal));
  if (!tool) fail('not_found');
  if (tool.status === 'retired') fail('retired');
  return tool;
}
