import test from 'node:test';
import assert from 'node:assert/strict';
import { handleHttpRequest } from '../src/entry.ts';
import type { EntryOptions, HttpRequest } from '../src/entry.ts';
import type { McpUpstream } from '../src/mcp.ts';
import { testConfig } from './helpers.ts';
import type { Config } from '../src/config.ts';

const requestId = '792f9382-b643-4fcb-baed-74282a7a3a23';

const makeOptions = (
  upstream: McpUpstream = { send: () => Promise.reject(new Error('unused')) },
  config: Config = testConfig(),
): { options: EntryOptions; lines: string[] } => {
  const lines: string[] = [];
  let now = 100;
  return {
    lines,
    options: {
      config,
      upstream,
      now: () => {
        now += 1;
        return now;
      },
      randomUUID: () => requestId,
      audit: (line) => lines.push(line),
    },
  };
};

const post = (body: unknown, headers: Record<string, string | string[] | undefined> = {}): HttpRequest => ({
  method: 'POST',
  headers: {
    authorization: 'Bearer inbound-test-token',
    'content-type': 'application/json',
    ...headers,
  },
  body: typeof body === 'string' ? body : JSON.stringify(body),
});

const ping = (): HttpRequest => post({ jsonrpc: '2.0', id: 1, method: 'ping' });

test('GETとDELETEは拒否する', async () => {
  for (const method of ['GET', 'DELETE']) {
    const { options } = makeOptions();
    const response = await handleHttpRequest({ method, headers: {}, body: '' }, options);
    assert.equal(response.status, 405);
    assert.equal(response.headers.allow, 'POST, OPTIONS');
    assert.equal(response.headers['cache-control'], 'no-store');
  }
});

test('Bearer認証とContent-Typeとbody上限を強制する', async () => {
  const missing = await handleHttpRequest(post({}, { authorization: undefined }), makeOptions().options);
  assert.equal(missing.status, 401);
  const wrong = await handleHttpRequest(post({}, { authorization: 'Bearer wrong' }), makeOptions().options);
  assert.equal(wrong.status, 401);
  const multiple = await handleHttpRequest(post({}, { authorization: ['Bearer inbound-test-token', 'Bearer wrong'] }), makeOptions().options);
  assert.equal(multiple.status, 401);
  const array = await handleHttpRequest(post({}, { authorization: ['Bearer inbound-test-token'] }), makeOptions().options);
  assert.equal(array.status, 401);
  const contentType = await handleHttpRequest(post({}, { 'content-type': 'text/plain' }), makeOptions().options);
  assert.equal(contentType.status, 415);
  const large = await handleHttpRequest(post('x'.repeat(1025)), makeOptions(undefined, testConfig({ maxBodyBytes: 1024 })).options);
  assert.equal(large.status, 413);
  const ok = await handleHttpRequest(ping(), makeOptions().options);
  assert.equal(ok.status, 200);
  assert.deepEqual(JSON.parse(ok.body).result, {});
});

test('Origin allowlist外と配列Originを拒否し、許可OriginにはCORS headerを返す', async () => {
  const config = testConfig({ allowedOrigins: ['https://chat.example.com'] });
  const denied = await handleHttpRequest(pingWithOrigin('https://evil.example.com'), makeOptions(undefined, config).options);
  assert.equal(denied.status, 403);
  assert.equal(denied.headers['access-control-allow-origin'], undefined);
  const array = await handleHttpRequest({
    ...ping(),
    headers: { ...ping().headers, origin: ['https://chat.example.com'] },
  }, makeOptions(undefined, config).options);
  assert.equal(array.status, 403);
  const allowed = await handleHttpRequest(pingWithOrigin('https://chat.example.com'), makeOptions(undefined, config).options);
  assert.equal(allowed.status, 200);
  assert.equal(allowed.headers['access-control-allow-origin'], 'https://chat.example.com');
  assert.equal(allowed.headers.vary, 'origin');
});

const pingWithOrigin = (origin: string): HttpRequest => ({
  ...ping(),
  headers: { ...ping().headers, origin },
});

test('OPTIONSと重複Originを処理する', async () => {
  const config = testConfig({ allowedOrigins: ['https://chat.example.com'] });
  const { options } = makeOptions(undefined, config);
  const response = await handleHttpRequest({
    method: 'OPTIONS',
    headers: { origin: 'https://chat.example.com' },
    body: '',
  }, options);
  assert.equal(response.status, 204);
  assert.equal(response.body, '');
  assert.equal(response.headers.allow, 'POST, OPTIONS');
  assert.equal(response.headers['access-control-allow-origin'], 'https://chat.example.com');
  const duplicate = await handleHttpRequest({
    method: 'OPTIONS',
    headers: { origin: ['https://chat.example.com', 'https://chat.example.com'] },
    body: '',
  }, options);
  assert.equal(duplicate.status, 403);
});

test('POSTのpingを処理し、監査にsecretを記録しない', async () => {
  const { options, lines } = makeOptions();
  const response = await handleHttpRequest(ping(), options);
  assert.equal(response.status, 200);
  assert.equal(lines.length, 1);
  assert.match(lines[0] ?? '', / ping - success \d+ -$/);
  assert.equal(lines[0]?.includes('inbound-test-token'), false);
});

test('不正JSONはJSON-RPC error、notificationは202を返す', async () => {
  const invalid = makeOptions();
  const bad = await handleHttpRequest(post('{"jsonrpc":'), invalid.options);
  assert.equal(bad.status, 200);
  assert.equal(JSON.parse(bad.body).error.code, -32700);
  assert.match(invalid.lines[0] ?? '', /error \d+ invalid_jsonrpc$/);
  const notification = makeOptions();
  const empty = await handleHttpRequest(post({ jsonrpc: '2.0', method: 'notifications/initialized' }), notification.options);
  assert.equal(empty.status, 202);
  assert.equal(empty.body, '');
});

test('tools/listの診断はwrite設定と件数だけで監査へ渡す', async () => {
  const upstream = {
    send: () => Promise.resolve({
      jsonrpc: '2.0', id: 1,
      result: { tools: [{ name: 'list_runtimes' }, { name: 'execute_code' }] },
    }),
  };
  const { options, lines } = makeOptions(upstream, testConfig({ writeEnabled: true }));
  const response = await handleHttpRequest(post({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }), options);
  assert.equal(response.status, 200);
  assert.equal(lines.includes('diagnostic tools/list writeEnabled=true upstreamCount=2 allowedCount=2'), true);
  assert.equal(lines.some((line) => / tools\/list - success \d+ -$/.test(line)), true);
  assert.equal(lines.join('\n').includes('execute_code'), false);
});

test('server/discoverの診断はwrite設定だけで監査へ渡す', async () => {
  const { options, lines } = makeOptions(undefined, testConfig({ writeEnabled: true }));
  const response = await handleHttpRequest(post({
    jsonrpc: '2.0', id: 1, method: 'server/discover',
    params: {
      _meta: {
        'io.modelcontextprotocol/protocolVersion': '2026-07-28',
        'io.modelcontextprotocol/clientCapabilities': {},
      },
    },
  }), options);
  assert.equal(response.status, 200);
  assert.equal(lines.includes('diagnostic server/discover writeEnabled=true'), true);
  assert.equal(lines.some((line) => / server\/discover - success \d+ -$/.test(line)), true);
  assert.equal(lines.join('\n').includes('inbound-test-token'), false);
});

test('tools/callの監査は工具名だけでcodeを記録しない', async () => {
  const upstream = {
    send: () => Promise.resolve({ jsonrpc: '2.0', id: 1, result: { runtimes: [] } }),
  };
  const { options, lines } = makeOptions(upstream);
  const response = await handleHttpRequest(post({
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'list_runtimes', arguments: { code: 'secret-code' } },
  }), options);
  assert.equal(response.status, 200);
  assert.match(lines[0] ?? '', / tools\/call list_runtimes error \d+ jsonrpc_error$/);
  assert.equal(lines[0]?.includes('secret-code'), false);
});

test('response化できない上流値と監査失敗を安全に処理する', async () => {
  const upstream = {
    send: () => Promise.resolve({ jsonrpc: '2.0', id: 1, result: { value: 1n } }),
  };
  const internal = makeOptions(upstream);
  const response = await handleHttpRequest(post({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_runtimes', arguments: {} } }), internal.options);
  assert.equal(response.status, 500);
  assert.equal(response.body.includes('1n'), false);
  assert.match(internal.lines[0] ?? '', /error \d+ internal_error$/);

  const auditFailure = makeOptions();
  auditFailure.options.audit = () => {
    throw new Error('audit-secret');
  };
  const ok = await handleHttpRequest(ping(), auditFailure.options);
  assert.equal(ok.status, 200);
  assert.equal(ok.body.includes('audit-secret'), false);
});

test('header名はcase-insensitiveに扱う', async () => {
  const request = ping();
  const response = await handleHttpRequest({
    ...request,
    headers: {
      Authorization: 'Bearer inbound-test-token',
      'Content-Type': 'application/json; charset=utf-8',
    },
  }, makeOptions().options);
  assert.equal(response.status, 200);
});
