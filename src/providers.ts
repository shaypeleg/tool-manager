import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import { canonical, fail, safeCode, ToolError } from './domain.ts';
import type { ApprovedTool, JsonObject } from './domain.ts';
import { fetchJson, openMcp } from './network.ts';
import type { NetworkLimits } from './network.ts';
import { parseManualTool } from './utcp.ts';

export interface Provider {
  compare(): Promise<void>;
  call(args: JsonObject): Promise<unknown>;
  close(): Promise<void>;
}

export async function openProvider(tool: ApprovedTool, secret: string, dirty: () => void, limits?: NetworkLimits): Promise<Provider> {
  if (tool.target.protocol === 'utcp') {
    const target = tool.target;
    return {
      async compare() {
        if (!target.manual) return;
        try {
          const manual = z.object({ manual_version: z.string(), utcp_version: z.string(), tools: z.array(z.object({
            name: z.string(), description: z.string(), inputs: z.unknown(), outputs: z.unknown(), tool_call_template: z.unknown(),
          })) }).parse(await fetchJson(target.manual, target.manualAuthentication?.type === 'none' ? '' : secret, limits,
            target.manualAuthentication ?? tool.credential.authentication));
          const advertised = manual.tools.find(value => value.name === tool.definition.name);
          if (!advertised) fail('definition_mismatch');
          try {
            const actual = parseManualTool(advertised);
            if (canonical(actual.definition) !== canonical(tool.definition) || canonical(actual.template) !== canonical(target.callTemplate)) fail('definition_mismatch');
          } catch { fail('definition_mismatch'); }
        } catch (error) { throw new ToolError(safeCode(error, 'metadata_unavailable')); }
      },
      async call(args) {
        const used = new Set<string>();
        const destination = target.callTemplate.url.replace(/\{([^}]+)\}/g, (_, key: string) => {
          used.add(key);
          if (typeof args[key] !== 'string' && typeof args[key] !== 'number') fail('invalid_arguments');
          const segment = String(args[key]);
          if (segment === '.' || segment === '..') fail('invalid_arguments');
          return encodeURIComponent(segment);
        });
        const url = new URL(destination);
        if (url.origin !== new URL(tool.credential.audience).origin) fail('unsafe_destination');
        const template = target.callTemplate;
        const headers = new Headers(template.headers);
        for (const key of template.header_fields ?? []) {
          used.add(key);
          if (args[key] === undefined) continue;
          if (typeof args[key] !== 'string' && typeof args[key] !== 'number' && typeof args[key] !== 'boolean') fail('invalid_arguments');
          const value = String(args[key]);
          if (/[\r\n]/.test(value)) fail('invalid_arguments');
          headers.set(key, value);
        }
        const body: JsonObject = {};
        if (template.body_field) used.add(template.body_field);
        for (const [key, value] of Object.entries(args)) {
          if (!used.has(key)) {
            if (template.http_method === 'POST' && !template.body_field) { body[key] = value; continue; }
            if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') fail('invalid_arguments');
            url.searchParams.set(key, String(value));
          }
        }
        const init: RequestInit = { method: template.http_method, headers };
        if (template.http_method === 'POST') {
          headers.set('Content-Type', 'application/json');
          const payload = template.body_field ? args[template.body_field] : body;
          if (payload !== undefined) init.body = JSON.stringify(payload);
        }
        return fetchJson(url.href, secret, limits, tool.credential.authentication, init);
      },
      async close() {},
    };
  }
  const connection = await openMcp(tool.target.endpoint, secret, dirty, limits);
  connection.client.setNotificationHandler(ToolListChangedNotificationSchema, () => { dirty(); });
  return {
    async compare() {
      try {
        let cursor: string | undefined;
        for (let page = 0; page < 100; page++) {
          const result = await connection.client.listTools(cursor ? { cursor } : undefined);
          const advertised = result.tools.find(value => value.name === tool.definition.name);
          if (advertised) {
            const selected = { name: advertised.name, description: advertised.description,
              inputSchema: advertised.inputSchema, outputSchema: advertised.outputSchema };
            if (canonical(selected) !== canonical(tool.definition)) fail('definition_mismatch');
            return;
          }
          cursor = result.nextCursor;
          if (!cursor) break;
        }
        fail('definition_mismatch');
      } catch (error) { throw new ToolError(safeCode(error, 'metadata_unavailable')); }
    },
    async call(args) {
      try {
        const result = await connection.client.callTool({ name: tool.definition.name, arguments: args });
        if (result.isError) fail('provider_unavailable');
        if (result.structuredContent) return result.structuredContent;
        const content = z.array(z.object({ type: z.literal('text'), text: z.string() })).parse(result.content);
        if (content.length !== 1 || !content[0]) fail('invalid_result');
        return JSON.parse(content[0].text) as unknown;
      } catch (error) { throw new ToolError(safeCode(error, 'provider_unavailable')); }
    },
    close: connection.close,
  };
}
