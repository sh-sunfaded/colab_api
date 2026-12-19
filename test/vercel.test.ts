import test from 'node:test';
import assert from 'node:assert/strict';
import handler, { createNativeFetch, createVercelHandler } from '../src/vercel.ts';
import type { NativeFetch, VercelRequest, VercelResponse } from '../src/vercel.ts';
import { baseEnv } from './helpers.ts';

const makeResponse = (): { response: VercelResponse; state: { status?: number; body?: string; ended: boolean; headers: Record<string, string> } } => {
  const state: { status?: number; body?: string; ended: boolean; headers: Record<string, string> } = { ended: false, headers: {} };
  const response: VercelResponse = {
    status: (code) => {
      state.status = code;
      return response;
    },
    setHeader: (name, value) => {
      state.headers[name] = value;
    },
    send: (body) => {
      state.body = body;
    },
    end: () => {
      state.ended = true;
    },
  };
  return { response, state };
};

const unusedFetch: NativeFetch = () => Promise.reject(new Error('unused'));

test('default handlerをexportする', () => {
  assert.equal(typeof handler, 'function');
});

test('配置不足はsecretなしの500を返す', async () => {
  const verify = createVercelHandler({ env: {}, fetchImpl: unusedFetch, randomUUID: () => 'id', audit: () => undefined });
  const { response, state } = makeResponse();
  const request: VercelRequest = {
    method: 'POST',
    headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
    body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
  };
  await verify(request, response);
  assert.equal(state.status, 500);
  assert.equal(state.body, '{"error":"Internal Server Error"}');
  assert.equal(state.body?.includes('GOOGLE_CLIENT_SECRET'), false);
});

test('配置不足でもGETは500ではなく405を返す', async () => {
  const verify = createVercelHandler({ env: {}, fetchImpl: unusedFetch, randomUUID: () => 'id', audit: () => undefined });
  const { response, state } = makeResponse();
  await verify({ method: 'GET', headers: {}, body: '' }, response);
  assert.equal(state.status, 405);
  assert.equal(state.headers.allow, 'POST, OPTIONS');
  assert.equal(state.body, '{"error":"Method Not Allowed"}');
});

test('配置済みのGETもOrigin検査と監査を経由する', async () => {
  const lines: string[] = [];
  const verify = createVercelHandler({
    env: { ...baseEnv(), ALLOWED_ORIGINS: 'https://chat.example.com' },
    fetchImpl: unusedFetch,
    now: () => 100,
    randomUUID: () => 'id',
    audit: (line) => lines.push(line),
  });

  const denied = makeResponse();
  await verify({ method: 'GET', headers: { origin: 'https://denied.example.com' } }, denied.response);
  assert.equal(denied.state.status, 403);
  assert.match(lines[0] ?? '', /^id GET - error 0 origin_denied$/);

  const allowed = makeResponse();
  await verify({ method: 'GET', headers: { origin: 'https://chat.example.com' } }, allowed.response);
  assert.equal(allowed.state.status, 405);
  assert.equal(allowed.state.headers['access-control-allow-origin'], 'https://chat.example.com');
  assert.match(lines[1] ?? '', /^id GET - error 0 method_not_allowed$/);
});

test('native fetch adapterはtimeout signalとresponseを引き渡す', async () => {
  const controller = new AbortController();
  let receivedSignal: AbortSignal | undefined;
  const fetchImpl: NativeFetch = (_url, init) => {
    receivedSignal = init.signal;
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({ value: 1 }),
      text: () => Promise.resolve('text'),
    });
  };
  const adapted = createNativeFetch(fetchImpl);
  const response = await adapted('https://example.com', {
    method: 'POST', headers: {}, body: '{}', signal: controller.signal,
  });
  assert.equal(receivedSignal, controller.signal);
  assert.deepEqual(await response.json(), { value: 1 });
  assert.equal(await response.text(), 'text');
});

test('Vercelのparsed bodyをHTTP入口へ渡せる', async () => {
  const verify = createVercelHandler({
    env: baseEnv(), fetchImpl: unusedFetch, randomUUID: () => 'id', audit: () => undefined,
  });
  const { response, state } = makeResponse();
  await verify({
    method: 'POST',
    headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
    body: { jsonrpc: '2.0', id: 1, method: 'ping' },
  }, response);
  assert.equal(state.status, 200);
  assert.deepEqual(JSON.parse(state.body ?? '{}').result, {});
});

test('notificationの空responseとmethod欠落を処理する', async () => {
  const verify = createVercelHandler({
    env: baseEnv(), fetchImpl: unusedFetch, randomUUID: () => 'id', audit: () => undefined,
  });
  const notification = makeResponse();
  await verify({
    method: 'POST',
    headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
    body: { jsonrpc: '2.0', method: 'notifications/initialized' },
  }, notification.response);
  assert.equal(notification.state.status, 202);
  assert.equal(notification.state.ended, true);
  assert.equal(notification.state.body, undefined);

  const missing = makeResponse();
  await verify({ headers: {}, body: '' }, missing.response);
  assert.equal(missing.state.status, 405);
});

test('bodyのJSON化失敗をsecretなしの500にする', async () => {
  const verify = createVercelHandler({
    env: baseEnv(), fetchImpl: unusedFetch, randomUUID: () => 'id', audit: () => undefined,
  });
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  const { response, state } = makeResponse();
  await verify({ method: 'POST', headers: {}, body: cyclic }, response);
  assert.equal(state.status, 500);
  assert.equal(state.body?.includes('secret'), false);
});
