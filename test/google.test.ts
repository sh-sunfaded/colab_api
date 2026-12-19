import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleClient, normalizeGoogleResponse } from '../src/google.ts';
import type { GoogleFetchRequest, GoogleFetchResponse } from '../src/google.ts';

const terminal = (id: unknown, result: unknown = { ok: true }): string => JSON.stringify({ jsonrpc: '2.0', id, result });

test('JSON responseは要求idだけを受け付ける', () => {
  assert.deepEqual(normalizeGoogleResponse(terminal(1, { value: 1 }), 1), { jsonrpc: '2.0', id: 1, result: { value: 1 } });
  assert.throws(() => normalizeGoogleResponse(terminal(2), 1), /Invalid/);
  assert.throws(() => normalizeGoogleResponse(''), /Invalid/);
  assert.throws(() => normalizeGoogleResponse('{'), /Invalid/);
});

test('SSEのprogressを分離し、要求idのterminal responseだけを返す', () => {
  const text = [
    'event: progress',
    'data: {"jsonrpc":"2.0","method":"notifications/progress","params":{"progress":1}}',
    '',
    'event: message',
    `data: ${terminal('request-1', { structuredContent: { stdout: 'ok' } })}`,
    '',
  ].join('\n');
  assert.deepEqual(normalizeGoogleResponse(text, 'request-1'), {
    jsonrpc: '2.0', id: 'request-1', result: { structuredContent: { stdout: 'ok' } },
  });
});

test('SSEのdata複数行を1つのJSONへ結合する', () => {
  const text = 'data: {"jsonrpc":"2.0","id":1,\ndata: "result":{"text":"hello"}}\n\n';
  assert.deepEqual(normalizeGoogleResponse(text, 1), {
    jsonrpc: '2.0', id: 1, result: { text: 'hello' },
  });
});

test('要求idと異なるterminalや重複terminalを拒否する', () => {
  assert.throws(() => normalizeGoogleResponse(`data: ${terminal(2)}\n\n`, 1), /Invalid/);
  assert.throws(() => normalizeGoogleResponse(`data: ${terminal(1)}\n\ndata: ${terminal(1)}\n\n`, 1), /Invalid/);
  assert.throws(() => normalizeGoogleResponse(`data: ${terminal(1)}\n\ndata: ${terminal(2)}\n\n`, 1), /Invalid/);
  assert.throws(() => normalizeGoogleResponse('data: not-json\n\n', 1), /Invalid/);
});

const fetchResponse = (text: string, ok = true, status = 200): GoogleFetchResponse => ({
  ok,
  status,
  text: () => Promise.resolve(text),
});

test('Google MCPへJSON-RPCを転送し、Google認証headerだけを付ける', async () => {
  const requests: { url: string; init: GoogleFetchRequest }[] = [];
  const client = createGoogleClient({
    url: 'https://colaboratory.googleapis.com/mcp',
    projectId: 'project-id',
    getAccessToken: () => Promise.resolve('google-access-token'),
    timeoutMs: 1000,
    fetchImpl: (url, init) => {
      requests.push({ url, init });
      return Promise.resolve(fetchResponse(terminal(1)));
    },
  });
  const result = await client.send('{"jsonrpc":"2.0","id":1,"method":"ping"}', 1);
  assert.deepEqual(result, JSON.parse(terminal(1)));
  assert.equal(requests.length, 1);
  const request = requests[0];
  assert.equal(request?.url, 'https://colaboratory.googleapis.com/mcp');
  assert.equal(request?.init.method, 'POST');
  assert.equal(request?.init.headers.authorization, 'Bearer google-access-token');
  assert.equal(request?.init.headers['x-goog-user-project'], 'project-id');
  assert.equal(request?.init.headers.accept, 'application/json, text/event-stream');
  assert.equal(JSON.stringify(request?.init.headers).includes('inbound'), false);
  assert.equal(request?.init.signal instanceof AbortSignal, true);
});

test('上流errorとfetch例外を秘密値なしで拒否する', async () => {
  const cases = [
    () => Promise.resolve(fetchResponse('secret-body', false, 401)),
    () => Promise.reject(new Error('google-access-token-secret')),
    () => Promise.resolve({ ok: true, status: 200, text: () => Promise.reject(new Error('read-secret')) }),
  ];
  for (const fetchImpl of cases) {
    const client = createGoogleClient({
      url: 'https://example.com/mcp', projectId: 'project', getAccessToken: () => Promise.resolve('token'), timeoutMs: 1000, fetchImpl,
    });
    await assert.rejects(client.send('{}', 1), (error: unknown) => {
      const message = error instanceof Error ? error.message : '';
      assert.equal(message.includes('secret'), false);
      assert.equal(message.includes('google-access-token'), false);
      return true;
    });
  }
});

test('timeoutをsanitized errorへ変換する', async () => {
  const client = createGoogleClient({
    url: 'https://example.com/mcp',
    projectId: 'project',
    getAccessToken: () => Promise.resolve('token'),
    timeoutMs: 5,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      init.signal.addEventListener('abort', () => reject(new Error('abort-secret')), { once: true });
    }),
  });
  await assert.rejects(client.send('{}', 1), /timed out/);
});

test('不正なtimeoutを配置時に拒否する', () => {
  assert.throws(() => createGoogleClient({
    url: 'https://example.com/mcp', projectId: 'project', getAccessToken: () => Promise.resolve('token'), timeoutMs: 0,
    fetchImpl: () => Promise.resolve(fetchResponse('')),
  }), /timeout/);
});
