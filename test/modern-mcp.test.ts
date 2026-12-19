import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMcpRequest } from '../src/mcp.ts';
import type { McpUpstream } from '../src/mcp.ts';
import type { JsonRpcId, ParsedJsonRpc } from '../src/jsonrpc.ts';
import { testPolicy } from './helpers.ts';

const parsed = (method: string, params?: unknown, id: JsonRpcId | undefined = 1): ParsedJsonRpc => ({
  request: {
    jsonrpc: '2.0',
    id,
    method,
    ...(params === undefined ? {} : { params }),
  },
  notification: false,
});

const options = (upstream: McpUpstream) => ({
  protocolVersion: '2026-07-28',
  serverVersion: '0.1.0',
  policy: testPolicy({ writeEnabled: false }),
  upstream,
});

const modernParams = (protocolVersion = '2026-07-28') => ({
  _meta: {
    'io.modelcontextprotocol/protocolVersion': protocolVersion,
    'io.modelcontextprotocol/clientInfo': { name: 'test-client', version: '1.0.0' },
    'io.modelcontextprotocol/clientCapabilities': {},
  },
});

const unusedUpstream = (): McpUpstream => ({
  send: () => Promise.reject(new Error('upstream must not be called')),
});

test('server/discoverはmodern versionとserver identityを返す', async () => {
  const response = await handleMcpRequest(
    parsed('server/discover', modernParams()),
    options(unusedUpstream()),
  );
  assert.deepEqual(response, {
    jsonrpc: '2.0',
    id: 1,
    result: {
      resultType: 'complete',
      supportedVersions: [
        '2026-07-28',
        '2025-11-25',
        '2025-06-18',
        '2025-03-26',
        '2024-11-05',
        '2024-10-07',
      ],
      capabilities: { tools: { listChanged: false } },
      _meta: {
        'io.modelcontextprotocol/serverInfo': { name: 'colab_api', version: '0.1.0' },
      },
      ttlMs: 0,
      cacheScope: 'private',
    },
  });
});

test('server/discoverの診断はwrite設定だけで、失敗しても応答を変えない', async () => {
  const lines: string[] = [];
  const opts = {
    ...options(unusedUpstream()),
    policy: testPolicy({ writeEnabled: true }),
    diagnostic: (line: string) => lines.push(line),
  };
  const response = await handleMcpRequest(parsed('server/discover', modernParams()), opts);
  assert.equal(response?.result.resultType, 'complete');
  assert.deepEqual(lines, ['diagnostic server/discover writeEnabled=true']);
  assert.equal(JSON.stringify(response).includes('diagnostic'), false);

  const throwing = {
    ...options(unusedUpstream()),
    diagnostic: () => { throw new Error('diagnostic-secret'); },
  };
  const survived = await handleMcpRequest(parsed('server/discover', modernParams()), throwing);
  assert.equal(survived?.result.resultType, 'complete');
  assert.equal(JSON.stringify(survived).includes('diagnostic-secret'), false);
});

test('server/discoverは不正なenvelopeと未対応versionを拒否する', async () => {
  const cases = [
    { params: undefined, code: -32602 },
    { params: { _meta: null }, code: -32602 },
    { params: modernParams('2025-11-25'), code: -32022 },
    { params: { ...modernParams(), cursor: 'next' }, code: -32602 },
  ];
  for (const item of cases) {
    const response = await handleMcpRequest(
      parsed('server/discover', item.params),
      options(unusedUpstream()),
    );
    assert.equal(response?.error.code, item.code);
  }
});

test('modern tools/listはlegacy上流へ変換し、必須のresult fieldを付ける', async () => {
  const calls: { body: string; expectedId?: JsonRpcId }[] = [];
  const upstream: McpUpstream = {
    send: (body, expectedId) => {
      calls.push({ body, ...(expectedId === undefined ? {} : { expectedId }) });
      return Promise.resolve({
        jsonrpc: '2.0',
        id: 1,
        result: { tools: [{ name: 'list_runtimes' }, { name: 'execute_code' }] },
      });
    },
  };
  const response = await handleMcpRequest(
    parsed('tools/list', modernParams()),
    options(upstream),
  );
  assert.deepEqual(response, {
    jsonrpc: '2.0',
    id: 1,
    result: {
      resultType: 'complete',
      tools: [{ name: 'list_runtimes' }],
      _meta: {
        'io.modelcontextprotocol/serverInfo': { name: 'colab_api', version: '0.1.0' },
      },
      ttlMs: 0,
      cacheScope: 'private',
    },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(JSON.parse(calls[0]?.body ?? '{}').params, {});
  assert.equal(calls[0]?.body.includes('io.modelcontextprotocol'), false);
});

test('modern tools/listは不正なenvelopeとpaginationを上流へ転送しない', async () => {
  let calls = 0;
  const upstream: McpUpstream = {
    send: () => {
      calls += 1;
      return Promise.resolve({ jsonrpc: '2.0', id: 1, result: { tools: [] } });
    },
  };
  const missingCapabilities = modernParams();
  delete (missingCapabilities._meta as Record<string, unknown>)['io.modelcontextprotocol/clientCapabilities'];
  const cases = [
    { params: { ...modernParams(), cursor: 'next' }, code: -32602 },
    { params: { _meta: missingCapabilities._meta }, code: -32602 },
    { params: modernParams('2025-11-25'), code: -32022 },
  ];
  for (const item of cases) {
    const response = await handleMcpRequest(parsed('tools/list', item.params), options(upstream));
    assert.equal(response?.error.code, item.code);
  }
  assert.equal(calls, 0);
});

test('modern tools/callは_metaを除去し、resultTypeとcontentを補う', async () => {
  const calls: { body: string }[] = [];
  const upstream: McpUpstream = {
    send: body => {
      calls.push({ body });
      return Promise.resolve({
        jsonrpc: '2.0',
        id: 1,
        result: {
          runtimes: [{ name: 'runtimes/runtime-1', connectionInfo: { token: 'secret' } }],
        },
      });
    },
  };
  const response = await handleMcpRequest(parsed('tools/call', {
    ...modernParams(),
    name: 'list_runtimes',
    arguments: {},
  }), options(upstream));
  assert.deepEqual(response, {
    jsonrpc: '2.0',
    id: 1,
    result: {
      resultType: 'complete',
      runtimes: [{ name: 'runtimes/runtime-1', connectionInfo: {} }],
      content: [],
      _meta: {
        'io.modelcontextprotocol/serverInfo': { name: 'colab_api', version: '0.1.0' },
      },
    },
  });
  const forwarded = JSON.parse(calls[0]?.body ?? '{}');
  assert.deepEqual(forwarded.params, { name: 'list_runtimes', arguments: {} });
  assert.equal(calls[0]?.body.includes('io.modelcontextprotocol'), false);
  assert.equal(calls[0]?.body.includes('secret'), false);
});

test('legacy initializeは支援する2025以前のversionをそのまま返す', async () => {
  for (const protocolVersion of ['2024-10-07', '2024-11-05', '2025-03-26', '2025-06-18']) {
    const response = await handleMcpRequest(parsed('initialize', {
      protocolVersion,
      capabilities: {},
      clientInfo: { name: 'legacy-client', version: '1.0.0' },
    }), options(unusedUpstream()));
    assert.equal(response?.result.protocolVersion, protocolVersion);
    assert.deepEqual(response?.result.serverInfo, { name: 'colab_api', version: '0.1.0' });
  }
});
