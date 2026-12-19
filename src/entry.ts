import { formatAuditLine } from './audit.ts';
import { isInboundAuthorized } from './auth.ts';
import type { Config } from './config.ts';
import { parseJsonRpc } from './jsonrpc.ts';
import { handleMcpRequest } from './mcp.ts';
import type { McpUpstream } from './mcp.ts';

export type HttpRequest = {
  method: string;
  headers: Record<string, string | string[] | undefined>;
  body: string;
};

export type HttpResponse = {
  status: number;
  headers: Record<string, string>;
  body: string;
};

export type EntryOptions = {
  config: Config;
  upstream: McpUpstream;
  now: () => number;
  randomUUID: () => string;
  audit: (line: string) => void;
};

type AuditOutcome = 'success' | 'error';

type RouteResult = {
  response: HttpResponse;
  audit: {
    method: string;
    toolName: string;
    outcome: AuditOutcome;
    errorKind: string;
  };
};

type HeaderValues = {
  values: string[];
  invalid: boolean;
};

const encoder = new TextEncoder();
const fieldPattern = /^[A-Za-z0-9_.:/-]{1,128}$/;

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const auditMethod = (method: string): string => fieldPattern.test(method) ? method : '-';

const headerValues = (
  headers: Record<string, string | string[] | undefined>,
  name: string,
): HeaderValues => {
  const values: string[] = [];
  let invalid = false;
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() !== name) {
      continue;
    }
    if (Array.isArray(value)) {
      invalid = true;
    } else if (value !== undefined) {
      values.push(value);
    }
  }
  return { values, invalid };
};

const responseHeaders = (origin: string | undefined, config: Config): Record<string, string> => {
  const headers: Record<string, string> = {
    'cache-control': 'no-store',
    vary: 'origin',
  };
  if (origin !== undefined && config.allowedOrigins.includes(origin)) {
    headers['access-control-allow-origin'] = origin;
  }
  return headers;
};

const jsonResponse = (
  status: number,
  payload: unknown,
  headers: Record<string, string>,
): HttpResponse => {
  const body = JSON.stringify(payload);
  if (body === undefined) {
    throw new Error('Invalid JSON response');
  }
  return {
    status,
    headers: { ...headers, 'content-type': 'application/json; charset=utf-8' },
    body,
  };
};

const routeError = (
  status: number,
  message: string,
  method: string,
  errorKind: string,
  headers: Record<string, string>,
  extraHeaders: Record<string, string> = {},
): RouteResult => ({
  response: jsonResponse(status, { error: message }, { ...headers, ...extraHeaders }),
  audit: { method, toolName: '-', outcome: 'error', errorKind },
});

const toolName = (params: unknown): string => {
  if (isRecord(params) && typeof params.name === 'string' && fieldPattern.test(params.name)) {
    return params.name;
  }
  return '-';
};

const route = async (request: HttpRequest, options: EntryOptions): Promise<RouteResult> => {
  const { config } = options;
  const method = auditMethod(request.method);
  const originHeader = headerValues(request.headers, 'origin');
  const origin = !originHeader.invalid && originHeader.values.length === 1 ? originHeader.values[0] : undefined;
  const headers = responseHeaders(origin, config);
  if (originHeader.invalid || originHeader.values.length > 1 || (
    origin !== undefined && config.allowedOrigins.length > 0 && !config.allowedOrigins.includes(origin)
  )) {
    return routeError(403, 'Forbidden', method, 'origin_denied', headers);
  }
  if (request.method === 'OPTIONS') {
    return {
      response: {
        status: 204,
        headers: {
          ...headers,
          allow: 'POST, OPTIONS',
          'access-control-allow-headers': 'authorization, content-type, accept, mcp-protocol-version, mcp-session-id',
          'access-control-max-age': '600',
        },
        body: '',
      },
      audit: { method, toolName: '-', outcome: 'success', errorKind: '-' },
    };
  }
  if (request.method !== 'POST') {
    return routeError(405, 'Method Not Allowed', method, 'method_not_allowed', headers, { allow: 'POST, OPTIONS' });
  }
  const authorizationHeader = headerValues(request.headers, 'authorization');
  const authorization = authorizationHeader.values.length === 1 ? authorizationHeader.values[0] : undefined;
  if (authorizationHeader.invalid || authorizationHeader.values.length !== 1 || !isInboundAuthorized(authorization, config.inboundToken)) {
    return routeError(401, 'Unauthorized', method, 'unauthorized', headers, { 'www-authenticate': 'Bearer' });
  }
  const contentTypeHeader = headerValues(request.headers, 'content-type');
  const contentType = contentTypeHeader.values.length === 1 ? contentTypeHeader.values[0] : undefined;
  if (contentTypeHeader.invalid || contentType === undefined || !/^application\/json(?:\s*;|\s*$)/i.test(contentType)) {
    return routeError(415, 'Unsupported Media Type', method, 'invalid_content_type', headers);
  }
  if (encoder.encode(request.body).length > config.maxBodyBytes) {
    return routeError(413, 'Payload Too Large', method, 'body_too_large', headers);
  }
  const parsed = parseJsonRpc(request.body);
  if (!parsed.ok) {
    return {
      response: jsonResponse(200, parsed.response, headers),
      audit: { method, toolName: '-', outcome: 'error', errorKind: 'invalid_jsonrpc' },
    };
  }
  const mcpMethod = auditMethod(parsed.value.request.method);
  const name = toolName(parsed.value.request.params);
  const response = await handleMcpRequest(parsed.value, {
    protocolVersion: config.googleProtocolVersion,
    serverVersion: '0.1.0',
    policy: {
      writeEnabled: config.writeEnabled,
      allowedVariants: config.allowedVariants,
      maxCodeBytes: config.maxCodeBytes,
    },
    upstream: options.upstream,
    diagnostic: options.audit,
  });
  if (response === null) {
    return {
      response: { status: 202, headers, body: '' },
      audit: { method: mcpMethod, toolName: name, outcome: 'success', errorKind: '-' },
    };
  }
  const outcome: AuditOutcome = 'error' in response ? 'error' : 'success';
  return {
    response: jsonResponse(200, response, headers),
    audit: {
      method: mcpMethod,
      toolName: name,
      outcome,
      errorKind: outcome === 'error' ? 'jsonrpc_error' : '-',
    },
  };
};

export const handleHttpRequest = async (
  request: HttpRequest,
  options: EntryOptions,
): Promise<HttpResponse> => {
  const started = options.now();
  const requestId = options.randomUUID();
  let result: RouteResult;
  try {
    result = await route(request, options);
  } catch {
    const originHeader = headerValues(request.headers, 'origin');
    const origin = !originHeader.invalid && originHeader.values.length === 1 ? originHeader.values[0] : undefined;
    result = {
      response: jsonResponse(500, { error: 'Internal Server Error' }, responseHeaders(origin, options.config)),
      audit: {
        method: auditMethod(request.method),
        toolName: '-',
        outcome: 'error',
        errorKind: 'internal_error',
      },
    };
  }
  try {
    options.audit(formatAuditLine({
      requestId,
      method: result.audit.method,
      toolName: result.audit.toolName,
      outcome: result.audit.outcome,
      durationMs: Math.max(0, options.now() - started),
      errorKind: result.audit.errorKind,
    }));
  } catch {
    return result.response;
  }
  return result.response;
};
