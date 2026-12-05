export type Json = null | boolean | number | string | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };
export type JsonSchema = Record<string, unknown>;

export type FailureCode =
  | 'unauthorized' | 'not_found' | 'denied' | 'setup_required' | 'invalid_catalog'
  | 'invalid_arguments' | 'task_ended' | 'retired' | 'definition_mismatch'
  | 'approval_unavailable' | 'metadata_unavailable' | 'provider_unavailable'
  | 'invalid_result' | 'unsafe_destination' | 'response_limit' | 'admission_changed';

export class ToolError extends Error {
  readonly code: FailureCode;
  readonly source?: 'model';
  readonly upstreamStatus?: number;
  constructor(code: FailureCode, upstream?: { source: 'model'; status?: number }) {
    super(code);
    this.name = 'ToolError';
    this.code = code;
    if (upstream) {
      this.source = upstream.source;
      if (upstream.status !== undefined && Number.isInteger(upstream.status) && upstream.status >= 400 && upstream.status <= 599) this.upstreamStatus = upstream.status;
    }
  }
}

export function fail(code: FailureCode): never { throw new ToolError(code); }
export function safeCode(error: unknown, fallback: FailureCode): FailureCode {
  return error instanceof ToolError ? error.code : fallback;
}

export interface Definition {
  name: string;
  description: string;
  inputSchema: JsonSchema;
  outputSchema: JsonSchema;
}
export type HttpAuthentication = { type: 'none' } | { type: 'bearer'; env: string } | { type: 'api_key'; env: string; header: string };
export interface HttpCallTemplate {
  name?: string | undefined;
  call_template_type: 'http'; http_method: 'GET' | 'POST'; url: string;
  content_type?: 'application/json' | undefined; body_field?: string | undefined; header_fields?: string[] | undefined;
  headers?: Record<string, string> | undefined;
  auth?: { auth_type: 'api_key'; api_key: string; var_name: string; location: 'header' } | undefined;
}
export type Target =
  | { protocol: 'mcp'; endpoint: string }
  | { protocol: 'utcp'; manual?: string | undefined; manualAuthentication?: HttpAuthentication | undefined; callTemplate: HttpCallTemplate };
export interface ApprovedTool {
  id: string;
  version: string;
  status: 'approved' | 'retired';
  visibility: string[];
  credential: { kind: 'user' | 'service'; audience: string; authentication?: HttpAuthentication | undefined };
  definition: Definition;
  target: Target;
}
export interface Catalog { revision: number; tools: ApprovedTool[] }
export interface Candidate {
  id: string;
  version: string;
  description: string;
  inputSchema: JsonSchema;
}
export interface Caller { id: string; policyContext: string; credentialContext: string }
export interface TaskContext { caller: Caller; taskId: string }
export interface SelectedTool {
  readonly id: string;
  readonly version: string;
  readonly definition: Readonly<Definition>;
  call(args: unknown): Promise<JsonObject>;
}
export interface Task {
  search(query: string): Promise<readonly Candidate[]>;
  select(id: string, version: string): Promise<SelectedTool>;
}

export function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const object = value as Record<string, unknown>;
    return `{${Object.keys(object).sort().map(key => `${JSON.stringify(key)}:${canonical(object[key])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

export function publicCandidate(tool: ApprovedTool): Candidate {
  return structuredClone({ id: tool.id, version: tool.version,
    description: tool.definition.description, inputSchema: tool.definition.inputSchema });
}

export function deepFreeze<T>(value: T): Readonly<T> {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
