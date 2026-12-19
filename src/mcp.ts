import {
  errorResponse,
  resultResponse,
} from './jsonrpc.ts';
import type {
  JsonRpcErrorResponse,
  JsonRpcId,
  JsonRpcRequest,
  JsonRpcResponse,
  ParsedJsonRpc,
} from './jsonrpc.ts';
import { isToolNameAllowed, validateToolCall } from './policy.ts';
import type { Policy } from './policy.ts';
import { redactSecrets } from './redact.ts';

export type McpUpstream = {
  send: (body: string, expectedId?: JsonRpcId) => Promise<unknown>;
};

export type McpOptions = {
  protocolVersion: string;
  serverVersion: string;
  policy: Policy;
  upstream: McpUpstream;
  diagnostic?: (line: string) => void;
};

type ForwardResult =
  | { ok: true; result: unknown }
  | { ok: false; response: JsonRpcErrorResponse };

const protocolVersionKey = 'io.modelcontextprotocol/protocolVersion';
const clientCapabilitiesKey = 'io.modelcontextprotocol/clientCapabilities';
const serverInfoKey = 'io.modelcontextprotocol/serverInfo';
const legacyProtocolVersions: readonly string[] = [
  '2025-11-25',
  '2025-06-18',
  '2025-03-26',
  '2024-11-05',
  '2024-10-07',
];

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const hasModernMeta = (request: JsonRpcRequest): boolean => (
  isRecord(request.params) && Object.prototype.hasOwnProperty.call(request.params, '_meta')
);

const modernEnvelopeError = (
  request: JsonRpcRequest,
  options: McpOptions,
): JsonRpcErrorResponse | null => {
  const id = request.id ?? null;
  if (!isRecord(request.params)) {
    return errorResponse(id, -32602, 'Invalid params');
  }
  const meta = request.params._meta;
  if (!isRecord(meta) || typeof meta[protocolVersionKey] !== 'string' || !isRecord(meta[clientCapabilitiesKey])) {
    return errorResponse(id, -32602, 'Invalid params');
  }
  if (meta[protocolVersionKey] !== options.protocolVersion) {
    return errorResponse(id, -32022, 'Unsupported protocol version');
  }
  return null;
};

const completeResult = (
  options: McpOptions,
  result: Record<string, unknown>,
  cacheable = false,
): Record<string, unknown> => ({
  ...result,
  resultType: 'complete',
  ...(cacheable ? { ttlMs: 0, cacheScope: 'private' } : {}),
  _meta: {
    [serverInfoKey]: { name: 'colab_api', version: options.serverVersion },
  },
});

const upstreamError = (id: JsonRpcId): JsonRpcErrorResponse => (
  errorResponse(id, -32603, 'Upstream request failed')
);

const forward = async (request: JsonRpcRequest, options: McpOptions): Promise<ForwardResult> => {
  const id = request.id ?? null;
  let body: string | undefined;
  try {
    body = JSON.stringify(request);
  } catch {
    return { ok: false, response: upstreamError(id) };
  }
  if (body === undefined) {
    return { ok: false, response: upstreamError(id) };
  }
  let payload: unknown;
  try {
    payload = await options.upstream.send(body, id);
  } catch {
    return { ok: false, response: upstreamError(id) };
  }
  if (!isRecord(payload) || payload.jsonrpc !== '2.0' || payload.id !== id || 'error' in payload || !('result' in payload) || payload.result === undefined) {
    return { ok: false, response: upstreamError(id) };
  }
  return { ok: true, result: payload.result };
};

const handleDiscover = (request: JsonRpcRequest, options: McpOptions): JsonRpcResponse => {
  const id = request.id ?? null;
  if (!hasModernMeta(request)) {
    return errorResponse(id, -32602, 'Invalid params');
  }
  const envelopeError = modernEnvelopeError(request, options);
  if (envelopeError !== null) {
    return envelopeError;
  }
  if (!isRecord(request.params) || Object.keys(request.params).some(key => key !== '_meta')) {
    return errorResponse(id, -32602, 'Invalid params');
  }
  try {
    options.diagnostic?.(`diagnostic server/discover writeEnabled=${options.policy.writeEnabled}`);
  } catch {
    // Diagnostic logging must not change the MCP response.
  }
  return resultResponse(id, completeResult(options, {
    supportedVersions: [...new Set([options.protocolVersion, ...legacyProtocolVersions])],
    capabilities: { tools: { listChanged: false } },
  }, true));
};

const handleToolsList = async (request: JsonRpcRequest, options: McpOptions): Promise<JsonRpcResponse> => {
  const id = request.id ?? null;
  const modern = hasModernMeta(request);
  if (modern) {
    const envelopeError = modernEnvelopeError(request, options);
    if (envelopeError !== null) {
      return envelopeError;
    }
  }
  if (request.params !== undefined) {
    if (!isRecord(request.params)) {
      return errorResponse(id, -32602, 'Invalid params');
    }
    const keys = Object.keys(request.params);
    if (modern ? keys.some(key => key !== '_meta') : keys.length > 0) {
      return errorResponse(id, -32602, 'Invalid params');
    }
  }
  const forwardRequest: JsonRpcRequest = modern ? { ...request, params: {} } : request;
  const forwarded = await forward(forwardRequest, options);
  if (!forwarded.ok) {
    return forwarded.response;
  }
  if (!isRecord(forwarded.result) || !Array.isArray(forwarded.result.tools) || forwarded.result.nextCursor !== undefined) {
    return upstreamError(id);
  }
  try {
    const tools: unknown[] = [];
    for (const tool of forwarded.result.tools) {
      if (!isRecord(tool) || typeof tool.name !== 'string') {
        return upstreamError(id);
      }
      if (isToolNameAllowed(tool.name, options.policy.writeEnabled)) {
        tools.push(redactSecrets(tool));
      }
    }
    try {
      options.diagnostic?.(
        `diagnostic tools/list writeEnabled=${options.policy.writeEnabled} upstreamCount=${forwarded.result.tools.length} allowedCount=${tools.length}`,
      );
    } catch {
      // Diagnostic logging must not change the MCP response.
    }
    const result = { tools };
    return resultResponse(id, modern ? completeResult(options, result, true) : result);
  } catch {
    return upstreamError(id);
  }
};

const handleToolsCall = async (request: JsonRpcRequest, options: McpOptions): Promise<JsonRpcResponse> => {
  const id = request.id ?? null;
  const modern = hasModernMeta(request);
  if (modern) {
    const envelopeError = modernEnvelopeError(request, options);
    if (envelopeError !== null) {
      return envelopeError;
    }
  }
  if (!isRecord(request.params) || typeof request.params.name !== 'string') {
    return errorResponse(id, -32602, 'Invalid params');
  }
  const args = request.params.arguments === undefined ? {} : request.params.arguments;
  const validated = validateToolCall(request.params.name, args, options.policy);
  if (!validated.ok) {
    return errorResponse(id, -32602, validated.error);
  }
  const forwardRequest: JsonRpcRequest = {
    jsonrpc: '2.0',
    id,
    method: 'tools/call',
    params: {
      name: request.params.name,
      arguments: validated.arguments,
    },
  };
  const forwarded = await forward(forwardRequest, options);
  if (!forwarded.ok) {
    return forwarded.response;
  }
  try {
    const redacted = redactSecrets(forwarded.result);
    if (!modern) {
      return resultResponse(id, redacted);
    }
    if (!isRecord(redacted) || (redacted.content !== undefined && !Array.isArray(redacted.content))) {
      return upstreamError(id);
    }
    return resultResponse(id, completeResult(options, {
      ...redacted,
      content: redacted.content ?? [],
    }));
  } catch {
    return upstreamError(id);
  }
};

export const handleMcpRequest = async (
  parsed: ParsedJsonRpc,
  options: McpOptions,
): Promise<JsonRpcResponse | null> => {
  const { request } = parsed;
  if (parsed.notification) {
    return null;
  }
  const id = request.id ?? null;
  if (request.method === 'notifications/initialized') {
    return errorResponse(id, -32600, 'Invalid Request');
  }
  if (request.method === 'ping') {
    return hasModernMeta(request)
      ? errorResponse(id, -32601, 'Method not found')
      : resultResponse(id, {});
  }
  if (request.method === 'initialize') {
    if (hasModernMeta(request)) {
      return errorResponse(id, -32601, 'Method not found');
    }
    if (!isRecord(request.params) || typeof request.params.protocolVersion !== 'string' || !legacyProtocolVersions.includes(request.params.protocolVersion)) {
      return errorResponse(id, -32602, 'Invalid params');
    }
    return resultResponse(id, {
      protocolVersion: request.params.protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'colab_api', version: options.serverVersion },
    });
  }
  if (request.method === 'server/discover') {
    return handleDiscover(request, options);
  }
  if (request.method === 'tools/list') {
    return handleToolsList(request, options);
  }
  if (request.method === 'tools/call') {
    return handleToolsCall(request, options);
  }
  return errorResponse(id, -32601, 'Method not found');
};
