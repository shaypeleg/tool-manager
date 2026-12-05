import { createOpenAICompatible } from '@ai-sdk/openai-compatible';

const tokenURL = 'https://account-iam.platform.saas.ibm.com/api/2.0/apikeys/token';
class WatsonxError extends Error {
  constructor(code, status) {
    super(code); this.name = 'WatsonxError'; this.code = code;
    if (Number.isInteger(status) && status >= 400 && status <= 599) this.status = status;
  }
}
function credential(value) {
  if (typeof value !== 'string' || !value || value.trim() !== value || /[\u0000-\u001f\u007f]/u.test(value)) throw new WatsonxError('watsonx_invalid_configuration');
  new Headers({ authorization: `Bearer ${value}` });
  return value;
}
function containsSecret(value, secrets) {
  if (typeof value === 'string') return [...secrets].some(secret => value.includes(secret));
  if (Array.isArray(value)) return value.some(item => containsSecret(item, secrets));
  return value !== null && typeof value === 'object'
    && Object.entries(value).some(([key, item]) => containsSecret(key, secrets) || containsSecret(item, secrets));
}
function waitFor(promise, signal) {
  if (signal?.aborted) return Promise.reject(new WatsonxError('watsonx_request_cancelled'));
  if (!signal) return promise;
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener('abort', abort); reject(new WatsonxError('watsonx_request_cancelled')); };
    signal.addEventListener('abort', abort, { once: true });
    promise.then(value => { signal.removeEventListener('abort', abort); resolve(value); }, error => { signal.removeEventListener('abort', abort); reject(error); });
  });
}

export function createWatsonxTransport({ instanceURL, apiKey, path }, { fetch: request = globalThis.fetch, now = Date.now } = {}) {
  let endpoint;
  try {
    credential(apiKey);
    const instance = new URL(instanceURL);
    if (instance.protocol !== 'https:' || instance.username || instance.password || instance.search || instance.hash
      || instance.href.includes(apiKey) || decodeURIComponent(instance.pathname).includes(apiKey)
      || !/^\/v1\/orchestrate\/[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(path) || path.includes(apiKey)) throw new Error();
    endpoint = `${instance.href.replace(/\/+$/, '')}${path}`;
  } catch { throw new WatsonxError('watsonx_invalid_configuration'); }
  const lease = { current: undefined, pending: undefined, issuedSecrets: new Set([apiKey]) };

  async function json(input, init, timeoutMs, maximum, signal, code, onEvent) {
    const bound = signal ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)]) : AbortSignal.timeout(timeoutMs);
    try {
      const response = await waitFor(Promise.resolve().then(() => request(input, { ...init, redirect: 'manual', signal: bound })), bound);
      if (response.status >= 300 && response.status < 400) { void response.body?.cancel().catch(() => {}); throw new Error(); }
      if (!response.ok) { void response.body?.cancel().catch(() => {}); return { status: response.status }; }
      const streaming = onEvent && response.headers.get('content-type')?.toLowerCase().startsWith('text/event-stream');
      if ((!streaming && !response.headers.get('content-type')?.toLowerCase().startsWith('application/json')) || Number(response.headers.get('content-length')) > maximum || !response.body) {
        void response.body?.cancel().catch(() => {}); throw new Error();
      }
      const reader = response.body.getReader();
      const chunks = [];
      let length = 0;
      const decoder = new TextDecoder();
      let pending = '';
      let eventName = '';
      let data = [];
      const line = async value => {
        if (!value) {
          if (data.length && data.join('\n') !== '[DONE]') {
            const event = JSON.parse(data.join('\n'));
            if (containsSecret(event, lease.issuedSecrets)) throw new Error();
            await onEvent(event, eventName);
          }
          eventName = ''; data = [];
        } else if (value.startsWith('event:')) eventName = value.slice(6).trim();
        else if (value.startsWith('data:')) data.push(value.slice(5).replace(/^ /, ''));
      };
      try {
        while (true) {
          const item = await waitFor(reader.read(), bound);
          if (item.done) break;
          length += item.value.byteLength;
          if (length > maximum) throw new Error();
          if (streaming) {
            pending += decoder.decode(item.value, { stream: true });
            // Retain a trailing CR so CRLF split across chunks remains one newline.
            let match;
            while ((match = /\r\n|\n|\r(?!$)/.exec(pending))) {
              await line(pending.slice(0, match.index));
              pending = pending.slice(match.index + match[0].length);
            }
          } else chunks.push(item.value);
        }
        if (streaming) {
          pending += decoder.decode();
          if (pending) await line(pending.replace(/\r$/, ''));
          await line('');
          return { status: response.status, streamed: true };
        }
        const bytes = Buffer.concat(chunks);
        const value = JSON.parse(bytes.toString('utf8'));
        return { status: response.status, value, bytes };
      } finally { void reader.cancel().catch(() => {}); }
    } catch { throw new WatsonxError(code); }
  }
  async function renew() {
    const issuedAt = now();
    const response = await json(tokenURL, { method: 'POST', headers: {
      'X-API-Key': apiKey, accept: 'application/json', 'content-type': 'application/json',
    }, body: JSON.stringify({ apikey: apiKey }) }, 15_000, 65_536, undefined, 'watsonx_authentication_failed');
    try {
      const { token, expires_in: seconds } = response.value ?? {};
      credential(token);
      if (response.status !== 200 || token.includes(apiKey) || !Number.isFinite(seconds) || seconds <= 0 || seconds > 86_400) throw new Error();
      const expiresAt = issuedAt + seconds * 1000;
      const refreshAt = expiresAt - Math.min(30_000, seconds * 100);
      if (!Number.isFinite(refreshAt) || refreshAt <= now()) throw new Error();
      lease.issuedSecrets.add(token);
      return { value: token, expiresAt, refreshAt };
    } catch { throw new WatsonxError('watsonx_authentication_failed', response.status); }
  }
  async function token(signal) {
    if (signal.aborted) throw new WatsonxError('watsonx_request_cancelled');
    if (lease.current && now() < lease.current.refreshAt) return lease.current;
    lease.pending ??= renew().then(value => { lease.current = value; return value; }).finally(() => { lease.pending = undefined; });
    return waitFor(lease.pending, signal);
  }
  async function authenticatedRequest(input, init, onEvent) {
    try {
      const original = input instanceof Request ? input : undefined;
      const target = new URL(original?.url ?? input.toString());
      if (target.href !== endpoint || (init?.method ?? original?.method ?? 'GET').toUpperCase() !== 'POST') throw new WatsonxError('watsonx_unsafe_destination');
      const signal = AbortSignal.any([AbortSignal.timeout(60_000), ...[init?.signal, original?.signal].filter(Boolean)]);
      const selected = await token(signal);
      if (now() >= selected.expiresAt) throw new WatsonxError('watsonx_authentication_failed');
      const headers = new Headers(original?.headers);
      new Headers(init?.headers).forEach((value, key) => headers.set(key, value));
      headers.delete('X-API-Key');
      headers.set('Authorization', `Bearer ${selected.value}`);
      const response = await json(input, { ...init, headers }, 60_000, 1_048_576, signal, 'watsonx_model_failed', onEvent);
      if (response.status === 401 && lease.current === selected) lease.current = undefined;
      if (response.status >= 400) throw new WatsonxError('watsonx_model_failed', response.status);
      if (response.streamed) return;
      if (!response.bytes || containsSecret(response.value, lease.issuedSecrets)) throw new WatsonxError('watsonx_model_failed');
      return new Response(JSON.stringify(response.value), { status: response.status, headers: { 'content-type': 'application/json' } });
    } catch (error) { throw error instanceof WatsonxError ? error : new WatsonxError('watsonx_model_failed'); }
  }
  return { endpoint,
    fetch: (input, init) => authenticatedRequest(input, init),
    stream: (input, init, onEvent) => authenticatedRequest(input, init, onEvent),
    assertSafe(value) {
      if (containsSecret(value, lease.issuedSecrets)) throw new WatsonxError('watsonx_model_failed');
    },
  };
}

export function createWatsonxOrchestrateModel({ instanceURL, apiKey, modelId }, dependencies) {
  if (typeof modelId !== 'string' || !modelId || /\s|[\u0000-\u001f\u007f]/u.test(modelId) || modelId.includes(apiKey)) {
    throw new WatsonxError('watsonx_invalid_configuration');
  }
  const transport = createWatsonxTransport({ instanceURL, apiKey, path: '/v1/orchestrate/gateway/model/chat/completions' }, dependencies);
  const provider = createOpenAICompatible({ name: 'watsonx-orchestrate',
    baseURL: transport.endpoint.slice(0, -'/chat/completions'.length), fetch: transport.fetch,
    // Groq returns reasoning but rejects its replay as reasoning_content. Keep
    // assistant text and tool-call/result correlation in subsequent requests.
    ...(modelId.startsWith('groq/') ? { transformRequestBody: body => ({ ...body,
      messages: body.messages.map(message => {
        if (message.role !== 'assistant') return message;
        const { reasoning_content, ...supported } = message;
        return supported;
      }),
    }) } : {}),
  });
  return provider.chatModel(modelId);
}
