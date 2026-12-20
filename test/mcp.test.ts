import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMcpRequest } from '../src/mcp.ts';
import type { McpUpstream } from '../src/mcp.ts';
import type { JsonRpcId, ParsedJsonRpc } from '../src/jsonrpc.ts';
import { executionId, runtimeName, sessionName, testPolicy } from './helpers.ts';

const parsed = (method: string, params?: unknown, id: JsonRpcId | undefined = 1, notification = false): ParsedJsonRpc => ({
  request: {
    jsonrpc: '2.0',
    id,
    method,
    ...(params === undefined ? {} : { params }),
  },
  notification,
});

const options = (upstream: McpUpstream, writeEnabled = false) => ({
  protocolVersion: '2026-07-28',
  serverVersion: '0.1.0',
  policy: testPolicy({ writeEnabled }),
  upstream,
});

const upstreamReturning = (payload: unknown, calls: { body: string; expectedId?: JsonRpcId }[]): McpUpstream => ({
  send: (body, expectedId) => {
    calls.push({ body, ...(expectedId === undefined ? {} : { expectedId }) });
    return Promise.resolve(payload);
  },
});

test('initialize returns capabilities and server info', async () => {
  const response = await handleMcpRequest(parsed('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'test' },
  }), options({ send: () => Promise.reject(new Error('unused')) }));
  assert.deepEqual(response, {
    jsonrpc: '2.0',
    id: 1,
    result: {
      protocolVersion: '2025-11-25',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'colab_api', version: '0.1.0' },
    },
  });
});

test('initialize rejects missing or unsupported protocol version', async () => {
  for (const params of [undefined, {}, { protocolVersion: '2026-07-28' }, { protocolVersion: '2020-01-01' }, null]) {
    const response = await handleMcpRequest(parsed('initialize', params), options({ send: () => Promise.reject(new Error('unused')) }));
    assert.equal(response?.error.code, -32602);
  }
});

test('ping returns an empty result', async () => {
  assert.deepEqual(await handleMcpRequest(parsed('ping'), options({ send: () => Promise.reject(new Error('unused')) })), {
    jsonrpc: '2.0', id: 1, result: {},
  });
});

test('initialized notification has no response', async () => {
  assert.equal(await handleMcpRequest(parsed('notifications/initialized', undefined, undefined, true), options({ send: () => Promise.reject(new Error('unused')) })), null);
  const response = await handleMcpRequest(parsed('notifications/initialized'), options({ send: () => Promise.reject(new Error('unused')) }));
  assert.equal(response?.error.code, -32600);
});

test('unknown method returns method not found, unknown notification is silent', async () => {
  const upstream = { send: () => Promise.reject(new Error('unused')) };
  const response = await handleMcpRequest(parsed('unknown'), options(upstream));
  assert.equal(response?.error.code, -32601);
  assert.equal(await handleMcpRequest(parsed('unknown', undefined, undefined, true), options(upstream)), null);
});

test('tools/listはallowlistで絞り込み、schemaのsecretも除去する', async () => {
  const calls: { body: string; expectedId?: JsonRpcId }[] = [];
  const payload = {
    jsonrpc: '2.0', id: 1,
    result: {
      tools: [
        { name: 'list_runtimes', inputSchema: { token: 'secret', safe: true } },
        { name: 'execute_code', inputSchema: {} },
        { name: 'unknown', inputSchema: {} },
      ],
    },
  };
  const response = await handleMcpRequest(parsed('tools/list', {}), options(upstreamReturning(payload, calls)));
  assert.deepEqual(response, {
    jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'list_runtimes', inputSchema: { safe: true } }] },
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0]?.expectedId, 1);
});

test('write有効時のtools/listはwrite工具も返す', async () => {
  const payload = { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'execute_code' }, { name: 'list_runtimes' }] } };
  const response = await handleMcpRequest(parsed('tools/list'), options(upstreamReturning(payload, []), true));
  assert.deepEqual(response?.result, { tools: [{ name: 'execute_code' }, { name: 'list_runtimes' }] });
});

test('tools/listの診断ログはwrite設定と件数だけで、失敗しても応答を変えない', async () => {
  const payload = {
    jsonrpc: '2.0', id: 1,
    result: { tools: [{ name: 'list_runtimes' }, { name: 'execute_code' }, { name: 'unknown' }] },
  };
  const lines: string[] = [];
  const opts = {
    ...options(upstreamReturning(payload, []), true),
    diagnostic: (line: string) => lines.push(line),
  };
  const response = await handleMcpRequest(parsed('tools/list'), opts);
  assert.equal(response?.result.tools.length, 2);
  assert.deepEqual(lines, ['diagnostic tools/list writeEnabled=true upstreamCount=3 allowedCount=2']);
  assert.equal(lines[0]?.includes('unknown'), false);

  const throwing = {
    ...options(upstreamReturning(payload, []), true),
    diagnostic: () => { throw new Error('diagnostic-secret'); },
  };
  const survived = await handleMcpRequest(parsed('tools/list'), throwing);
  assert.equal(survived?.result.tools.length, 2);
  assert.equal(JSON.stringify(survived).includes('diagnostic-secret'), false);
});

test('tools/listのpaginationと不正な上流応答を拒否する', async () => {
  let calls = 0;
  const upstream = { send: () => { calls += 1; return Promise.resolve({ jsonrpc: '2.0', id: 1, result: { tools: [], nextCursor: 'next' } }); } };
  const paginated = await handleMcpRequest(parsed('tools/list', { cursor: 'next' }), options(upstream));
  assert.equal(paginated?.error.code, -32602);
  assert.equal(calls, 0);
  const response = await handleMcpRequest(parsed('tools/list'), options(upstream));
  assert.equal(response?.error.code, -32603);
  assert.equal(calls, 1);
});

test('tools/callはpolicyを通し、上流応答のsecretを除去する', async () => {
  const calls: { body: string; expectedId?: JsonRpcId }[] = [];
  const payload = {
    jsonrpc: '2.0', id: 1,
    result: { runtimes: [{ name: 'runtimes/runtime-1', connectionInfo: { token: 'secret', url: 'https://runtime.example.com' } }] },
  };
  const response = await handleMcpRequest(parsed('tools/call', {
    name: 'list_runtimes', arguments: {}, ignored: 'not-forwarded',
  }), options(upstreamReturning(payload, calls)));
  assert.deepEqual(response, {
    jsonrpc: '2.0', id: 1,
    result: { runtimes: [{ name: 'runtimes/runtime-1', connectionInfo: { url: 'https://runtime.example.com' } }] },
  });
  const forwarded = JSON.parse(calls[0]?.body ?? '{}');
  assert.deepEqual(forwarded.params, { name: 'list_runtimes', arguments: {} });
  assert.equal(calls[0]?.body.includes('not-forwarded'), false);
});

test('write無効のexecute_codeは上流へ転送しない', async () => {
  let calls = 0;
  const upstream = { send: () => { calls += 1; return Promise.resolve({}); } };
  const response = await handleMcpRequest(parsed('tools/call', {
    name: 'execute_code', arguments: { code: 'print(1)', executionId, session: sessionName },
  }), options(upstream));
  assert.equal(response?.error.code, -32602);
  assert.equal(calls, 0);
});

test('write有効時のexecute_codeは検証済み引数を転送する', async () => {
  const calls: { body: string; expectedId?: JsonRpcId }[] = [];
  const payload = { jsonrpc: '2.0', id: 1, result: { structuredContent: { stdout: '1\n' } } };
  const response = await handleMcpRequest(parsed('tools/call', {
    name: 'execute_code',
    arguments: { code: 'print(1)', executionId, session: sessionName },
  }), options(upstreamReturning(payload, calls), true));
  assert.deepEqual(response?.result, { structuredContent: { stdout: '1\n' } });
  const forwarded = JSON.parse(calls[0]?.body ?? '{}');
  assert.equal(forwarded.params.name, 'execute_code');
  assert.equal(forwarded.params.arguments.executionId, executionId);
});

test('create_sessionはsessionIdを省略してもparentだけを上流へ転送する', async () => {
  const calls: { body: string; expectedId?: JsonRpcId }[] = [];
  const payload = { jsonrpc: '2.0', id: 1, result: { name: sessionName } };
  const response = await handleMcpRequest(parsed('tools/call', {
    name: 'create_session', arguments: { parent: runtimeName },
  }), options(upstreamReturning(payload, calls), true));
  assert.deepEqual(response?.result, { name: sessionName });
  const forwarded = JSON.parse(calls[0]?.body ?? '{}');
  assert.deepEqual(forwarded.params, {
    name: 'create_session', arguments: { parent: runtimeName },
  });
  assert.equal(Object.hasOwn(forwarded.params.arguments, 'sessionId'), false);
});

test('未知のnested引数と不正なparamsは上流へ転送しない', async () => {
  let calls = 0;
  const upstream = { send: () => { calls += 1; return Promise.resolve({}); } };
  const cases = [
    parsed('tools/call', { name: 'create_runtime', arguments: { requestId: executionId, runtime: { runtimeSpec: { variant: 'VARIANT_CPU', shape: 'SHAPE_STANDARD' }, connectionInfo: { token: 'x' } } } }),
    parsed('tools/call', { arguments: {} }),
    parsed('tools/call', { name: 1, arguments: {} }),
    parsed('tools/call', { name: 'list_runtimes', arguments: [] }),
    parsed('tools/call', null),
  ];
  for (const request of cases) {
    const response = await handleMcpRequest(request, options(upstream, true));
    assert.equal(response?.error.code, -32602);
  }
  assert.equal(calls, 0);
});

test('arguments省略は空objectとして扱う', async () => {
  const calls: { body: string; expectedId?: JsonRpcId }[] = [];
  const payload = { jsonrpc: '2.0', id: 1, result: { runtimes: [] } };
  const response = await handleMcpRequest(parsed('tools/call', { name: 'list_runtimes' }), options(upstreamReturning(payload, calls)));
  assert.equal(response?.result.runtimes.length, 0);
  assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}').params.arguments, {});
});

test('id付きnotificationは処理せず上流へも転送しない', async () => {
  let calls = 0;
  const upstream = { send: () => { calls += 1; return Promise.resolve({}); } };
  const response = await handleMcpRequest(parsed('tools/call', { name: 'list_runtimes' }, 1, true), options(upstream));
  assert.equal(response, null);
  assert.equal(calls, 0);
});

test('tools/callの上流失敗とredaction失敗を隠す', async () => {
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const upstreams = [
    { send: () => Promise.reject(new Error('upstream-secret')) },
    { send: () => Promise.resolve({ jsonrpc: '2.0', id: 2, result: {} }) },
    { send: () => Promise.resolve({ jsonrpc: '2.0', id: 1, error: { message: 'upstream-secret' } }) },
    { send: () => Promise.resolve({ jsonrpc: '2.0', id: 1 }) },
    { send: () => Promise.resolve({ jsonrpc: '2.0', id: 1, result: cyclic }) },
  ];
  for (const upstream of upstreams) {
    const response = await handleMcpRequest(parsed('tools/call', { name: 'list_runtimes', arguments: {} }), options(upstream));
    assert.equal(response?.error.code, -32603);
    assert.equal(JSON.stringify(response).includes('secret'), false);
  }
});

test('tools/listの不正なtool entryをsanitized errorにする', async () => {
  const payload = { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 1 }] } };
  const response = await handleMcpRequest(parsed('tools/list'), options(upstreamReturning(payload, [])));
  assert.equal(response?.error.code, -32603);
});
