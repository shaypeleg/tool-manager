import { Ajv } from 'ajv';
import { z } from 'zod';
import { canonical, fail } from './domain.ts';
import type { ApprovedTool, Catalog, JsonSchema } from './domain.ts';

const https = z.string().refine(value => {
  try {
    const authority = value.match(/^https:\/\/([^/?#]*)/)?.[1];
    if (!authority || /[{}]/.test(authority)) return false;
    const url = new URL(value.replace(/\{[a-zA-Z_][a-zA-Z0-9_]*\}/g, 'value'));
    return url.protocol === 'https:' && !url.username && !url.password && !url.hash;
  } catch { return false; }
});
const schema = z.record(z.string(), z.unknown()).refine(value => value.type === 'object');
const definition = z.strictObject({ name: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]*$/),
  description: z.string().min(1), inputSchema: schema, outputSchema: schema });
const entry = z.strictObject({
  id: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_.-]*$/), version: z.string().min(1),
  status: z.enum(['approved', 'retired']), visibility: z.array(z.string().min(1)).min(1),
  credential: z.strictObject({ kind: z.enum(['user', 'service']), audience: https }),
  definition,
  target: z.discriminatedUnion('protocol', [
    z.strictObject({ protocol: z.literal('mcp'), endpoint: https }),
    z.strictObject({ protocol: z.literal('utcp'), manual: https,
      callTemplate: z.strictObject({ call_template_type: z.literal('http'), http_method: z.literal('GET'), url: https }) }),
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
        : [tool.target.manual, tool.target.callTemplate.url];
      if (endpoints.some(url => new URL(url).origin !== audience.origin)) fail('invalid_catalog');
      if (tool.target.protocol === 'utcp') {
        const properties = tool.definition.inputSchema.properties as Record<string, unknown> | undefined;
        for (const match of tool.target.callTemplate.url.matchAll(/\{([^}]+)\}/g)) {
          if (!match[1] || !properties || !Object.hasOwn(properties, match[1])) fail('invalid_catalog');
        }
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
