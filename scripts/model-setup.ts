import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import type { LanguageModel } from 'ai';
import { strictFetch } from '../src/network.ts';
import { ToolError } from '../src/domain.ts';

type SetupCode = 'invalid_arguments' | 'conflicting_sources' | 'missing_base_url' | 'missing_model'
  | 'missing_api_key' | 'invalid_base_url' | 'invalid_model' | 'invalid_api_key' | 'module_load_failed' | 'invalid_model_export';
export type ModelSetup =
  | { kind: 'ready'; model: LanguageModel }
  | { kind: 'setup_required'; code: SetupCode; message: string };
type ModelSource = { kind: 'module'; path: string }
  | { kind: 'compatible'; baseURL: string; modelId: string; apiKey: string };

const instructions: Record<SetupCode, string> = {
  invalid_arguments: 'Usage: npm run eval -- --model-module PATH, or configure the compatible API in .env.',
  conflicting_sources: 'Choose TOOL_MANAGER_MODEL_MODULE or compatible API configuration. An explicit --model-module PATH overrides environment configuration.',
  missing_base_url: 'Set TOOL_MANAGER_BASE_URL to the HTTPS API prefix, or supply --model-module PATH.',
  missing_model: 'Set TOOL_MANAGER_MODEL to a model ID supported by the configured endpoint.',
  missing_api_key: 'Set TOOL_MANAGER_API_KEY in the host environment or ignored .env file.',
  invalid_base_url: 'TOOL_MANAGER_BASE_URL must be an HTTPS API prefix without credentials, query parameters, or a fragment.',
  invalid_model: 'TOOL_MANAGER_MODEL must be a nonempty model ID without whitespace or control characters.',
  invalid_api_key: 'TOOL_MANAGER_API_KEY must be a nonempty HTTP credential without control characters.',
  module_load_failed: 'The trusted model module could not be loaded. Check its path and host configuration.',
  invalid_model_export: 'The trusted model module must default-export an AI SDK language model or a nonempty model ID.',
};
function setupRequired(code: SetupCode): Extract<ModelSetup, { kind: 'setup_required' }> {
  return { kind: 'setup_required', code, message: `Model setup required (${code}). ${instructions[code]}` };
}
function present(value: string | undefined): value is string { return value !== undefined && value.trim().length > 0; }
function containsCredential(value: unknown, credential: string): boolean {
  if (typeof value === 'string') return value.includes(credential);
  if (Array.isArray(value)) return value.some(item => containsCredential(item, credential));
  return value !== null && typeof value === 'object'
    && Object.entries(value).some(([key, item]) => key.includes(credential) || containsCredential(item, credential));
}
function isModel(value: unknown): value is LanguageModel {
  if (typeof value === 'string') return value.trim().length > 0;
  if (value === null || typeof value !== 'object') return false;
  const model = value as Record<string, unknown>;
  return ['v2', 'v3', 'v4'].includes(String(model.specificationVersion))
    && typeof model.provider === 'string' && typeof model.modelId === 'string'
    && typeof model.doGenerate === 'function' && typeof model.doStream === 'function';
}

export async function loadConfiguredModel(args: readonly string[], env: Readonly<NodeJS.ProcessEnv>): Promise<ModelSetup> {
  let source: ModelSource;
  if (args.length > 0) {
    if (args.length !== 2 || args[0] !== '--model-module' || !present(args[1])) return setupRequired('invalid_arguments');
    source = { kind: 'module', path: args[1] };
  } else if (present(env.TOOL_MANAGER_MODEL_MODULE)) {
    if (present(env.TOOL_MANAGER_BASE_URL) || present(env.TOOL_MANAGER_MODEL)) return setupRequired('conflicting_sources');
    source = { kind: 'module', path: env.TOOL_MANAGER_MODEL_MODULE };
  } else {
    if (!present(env.TOOL_MANAGER_BASE_URL)) return setupRequired('missing_base_url');
    if (!present(env.TOOL_MANAGER_MODEL)) return setupRequired('missing_model');
    if (!present(env.TOOL_MANAGER_API_KEY)) return setupRequired('missing_api_key');
    let url: URL;
    try { url = new URL(env.TOOL_MANAGER_BASE_URL); } catch { return setupRequired('invalid_base_url'); }
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) return setupRequired('invalid_base_url');
    if (/\s|[\u0000-\u001f\u007f]/u.test(env.TOOL_MANAGER_MODEL)
      || env.TOOL_MANAGER_MODEL.includes(env.TOOL_MANAGER_API_KEY)) return setupRequired('invalid_model');
    if (/[\u0000-\u001f\u007f]/u.test(env.TOOL_MANAGER_API_KEY) || env.TOOL_MANAGER_API_KEY.trim() !== env.TOOL_MANAGER_API_KEY) return setupRequired('invalid_api_key');
    try { new Headers({ authorization: `Bearer ${env.TOOL_MANAGER_API_KEY}` }); } catch { return setupRequired('invalid_api_key'); }
    source = { kind: 'compatible', baseURL: url.href.replace(/\/+$/, ''), modelId: env.TOOL_MANAGER_MODEL, apiKey: env.TOOL_MANAGER_API_KEY };
  }
  if (source.kind === 'module') {
    try {
      const module: { default?: unknown } = await import(pathToFileURL(resolve(source.path)).href);
      return isModel(module.default) ? { kind: 'ready', model: module.default } : setupRequired('invalid_model_export');
    } catch { return setupRequired('module_load_failed'); }
  }
  try {
    const endpoint = `${source.baseURL}/chat/completions`;
    const request = strictFetch(endpoint, source.apiKey, { timeoutMs: 60_000, maxResponseBytes: 1_048_576 });
    const credential = source.apiKey;
    const provider = createOpenAICompatible({ name: 'configured-compatible', baseURL: source.baseURL, apiKey: source.apiKey,
      fetch: async (input, init) => {
        const response = await request(input, init);
        if (!response.body) return response;
        const text = await response.text();
        let parsed: unknown;
        try { parsed = JSON.parse(text) as unknown; } catch { parsed = text; }
        if (containsCredential(parsed, credential)) throw new ToolError('invalid_result');
        return new Response(text, { status: response.status, statusText: response.statusText, headers: response.headers });
      } });
    return { kind: 'ready', model: provider.chatModel(source.modelId) };
  } catch { return setupRequired('invalid_base_url'); }
}
