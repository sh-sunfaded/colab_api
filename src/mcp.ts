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
};

type ForwardResult =
  | { ok: true; result: unknown }
  | { ok: false; response: JsonRpcErrorResponse };

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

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

const handleToolsList = async (request: JsonRpcRequest, options: McpOptions): Promise<JsonRpcResponse> => {
  const id = request.id ?? null;
  if (request.params !== undefined && (!isRecord(request.params) || Object.keys(request.params).length > 0)) {
    return errorResponse(id, -32602, 'Invalid params');
  }
  const forwarded = await forward(request, options);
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
    return resultResponse(id, { tools });
  } catch {
    return upstreamError(id);
  }
};

const handleToolsCall = async (request: JsonRpcRequest, options: McpOptions): Promise<JsonRpcResponse> => {
  const id = request.id ?? null;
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
    return resultResponse(id, redactSecrets(forwarded.result));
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
    return resultResponse(id, {});
  }
  if (request.method === 'initialize') {
    if (!isRecord(request.params) || request.params.protocolVersion !== options.protocolVersion) {
      return errorResponse(id, -32602, 'Invalid params');
    }
    return resultResponse(id, {
      protocolVersion: options.protocolVersion,
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'colab_api', version: options.serverVersion },
    });
  }
  if (request.method === 'tools/list') {
    return handleToolsList(request, options);
  }
  if (request.method === 'tools/call') {
    return handleToolsCall(request, options);
  }
  return errorResponse(id, -32601, 'Method not found');
};
