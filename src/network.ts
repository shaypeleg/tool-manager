import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { fail, safeCode, ToolError } from './domain.ts';
import type { HttpAuthentication } from './domain.ts';

export interface NetworkLimits { timeoutMs: number; maxResponseBytes: number }
export const defaultLimits: NetworkLimits = { timeoutMs: 10_000, maxResponseBytes: 1_048_576 };

export function strictFetch(endpoint: string, secret: string, limits: NetworkLimits = defaultLimits, allowEventStream = false,
  authentication?: HttpAuthentication): typeof fetch {
  const approved = new URL(endpoint);
  if (approved.protocol !== 'https:' || approved.username || approved.password || approved.hash
    || authentication?.type !== 'none' && !secret || /[\r\n]/.test(secret)) fail('unsafe_destination');
  return async (input, init) => {
    try {
      const target = new URL(input instanceof Request ? input.url : input.toString());
      if (target.href !== approved.href) fail('unsafe_destination');
      const headers = new Headers(input instanceof Request ? input.headers : undefined);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      if (authentication?.type === 'api_key') headers.set(authentication.header, secret);
      else if (authentication?.type !== 'none') headers.set('Authorization', `Bearer ${secret}`);
      const signals = [AbortSignal.timeout(limits.timeoutMs)];
      if (init?.signal) signals.push(init.signal);
      if (input instanceof Request && input.signal) signals.push(input.signal);
      const response = await fetch(input, { ...init, headers, redirect: 'manual', signal: AbortSignal.any(signals) });
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel();
        fail('unsafe_destination');
      }
      if (!response.body) return response;
      const eventStream = allowEventStream && (response.headers.get('content-type')?.startsWith('text/event-stream') ?? false);
      const declaredSize = Number(response.headers.get('content-length'));
      if (!eventStream && declaredSize > limits.maxResponseBytes) {
        await response.body.cancel();
        fail('response_limit');
      }
      const reader = response.body.getReader();
      let bytes = 0;
      let previousNewline = false;
      const body = new ReadableStream<Uint8Array>({
        async pull(controller) {
          try {
            const item = await reader.read();
            if (item.done) { controller.close(); return; }
            for (const byte of item.value) {
              bytes++;
              if (bytes > limits.maxResponseBytes) fail('response_limit');
              if (eventStream) {
                if (byte === 10 && previousNewline) bytes = 0;
                if (byte !== 13) previousNewline = byte === 10;
              }
            }
            controller.enqueue(item.value);
          } catch (error) {
            void reader.cancel().catch(() => {});
            controller.error(new ToolError(safeCode(error, 'provider_unavailable')));
          }
        },
        cancel: reason => reader.cancel(reason),
      });
      return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers });
    } catch (error) { throw new ToolError(safeCode(error, 'provider_unavailable')); }
  };
}

export async function fetchJson(endpoint: string, secret: string, limits?: NetworkLimits, authentication?: HttpAuthentication,
  init: RequestInit = { method: 'GET' }): Promise<unknown> {
  const response = await strictFetch(endpoint, secret, limits, false, authentication)(endpoint, init);
  if (!response.ok) { await response.body?.cancel(); fail('provider_unavailable'); }
  try { return await response.json(); } catch (error) { throw new ToolError(safeCode(error, 'provider_unavailable')); }
}

export async function openMcp(endpoint: string, secret: string, dirty: () => void = () => {}, limits: NetworkLimits = defaultLimits) {
  const client = new Client({ name: 'tool-server-manager', version: '0.1.0' });
  client.onerror = () => dirty();
  client.onclose = () => dirty();
  const transport = new StreamableHTTPClientTransport(new URL(endpoint), {
    fetch: strictFetch(endpoint, secret, limits, true),
    reconnectionOptions: { initialReconnectionDelay: 100, maxReconnectionDelay: 100,
      reconnectionDelayGrowFactor: 1, maxRetries: 0 },
    requestInit: { redirect: 'manual' },
  });
  try { await client.connect(transport, { timeout: limits.timeoutMs }); }
  catch (error) { await client.close().catch(() => {}); throw new ToolError(safeCode(error, 'provider_unavailable')); }
  let closing: Promise<void> | undefined;
  return { client, close: () => {
    closing ??= (async () => {
      let deadline: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([transport.terminateSession(), new Promise<void>(resolve => {
          deadline = setTimeout(resolve, Math.min(limits.timeoutMs, 1000));
        })]);
      }
      catch {}
      finally { if (deadline) clearTimeout(deadline); await client.close(); }
    })();
    return closing;
  } };
}
