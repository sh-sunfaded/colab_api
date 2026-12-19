export type JsonRpcId = string | number | null;

export type JsonRpcRequest = {
  jsonrpc: '2.0';
  id: JsonRpcId | undefined;
  method: string;
  params?: unknown;
};

export type JsonRpcResultResponse = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  result: unknown;
};

export type JsonRpcErrorResponse = {
  jsonrpc: '2.0';
  id: JsonRpcId;
  error: {
    code: number;
    message: string;
  };
};

export type JsonRpcResponse = JsonRpcResultResponse | JsonRpcErrorResponse;

export type ParsedJsonRpc = {
  request: JsonRpcRequest;
  notification: boolean;
};

export type ParseResult =
  | { ok: true; value: ParsedJsonRpc }
  | { ok: false; response: JsonRpcErrorResponse };

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isId = (value: unknown): value is JsonRpcId => (
  value === null || typeof value === 'string' || (typeof value === 'number' && Number.isFinite(value))
);

export const resultResponse = (id: JsonRpcId, result: unknown): JsonRpcResultResponse => ({
  jsonrpc: '2.0',
  id,
  result,
});

export const errorResponse = (id: JsonRpcId, code: number, message: string): JsonRpcErrorResponse => ({
  jsonrpc: '2.0',
  id,
  error: { code, message },
});

const invalidRequest = (id: JsonRpcId = null): ParseResult => ({
  ok: false,
  response: errorResponse(id, -32600, 'Invalid Request'),
});

export const parseJsonRpc = (text: string): ParseResult => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return { ok: false, response: errorResponse(null, -32700, 'Parse error') };
  }
  if (!isRecord(value) || value.jsonrpc !== '2.0' || typeof value.method !== 'string' || value.method === '') {
    return invalidRequest();
  }
  const hasId = Object.prototype.hasOwnProperty.call(value, 'id');
  let id: JsonRpcId | undefined;
  if (hasId) {
    if (!isId(value.id)) {
      return invalidRequest();
    }
    id = value.id;
  }
  const request: JsonRpcRequest = {
    jsonrpc: '2.0',
    id,
    method: value.method,
    ...(Object.prototype.hasOwnProperty.call(value, 'params') ? { params: value.params } : {}),
  };
  return { ok: true, value: { request, notification: !hasId } };
};
