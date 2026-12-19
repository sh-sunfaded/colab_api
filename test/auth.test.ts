import test from 'node:test';
import assert from 'node:assert/strict';
import { createGoogleTokenProvider, isInboundAuthorized } from '../src/auth.ts';
import type { FetchRequest, FetchResponse } from '../src/auth.ts';

test('正しいBearer tokenだけを通す', () => {
  assert.equal(isInboundAuthorized('Bearer inbound-test-token', 'inbound-test-token'), true);
  assert.equal(isInboundAuthorized('Bearer wrong', 'inbound-test-token'), false);
  assert.equal(isInboundAuthorized('bearer inbound-test-token', 'inbound-test-token'), false);
  assert.equal(isInboundAuthorized('Bearer  inbound-test-token', 'inbound-test-token'), false);
  assert.equal(isInboundAuthorized(undefined, 'inbound-test-token'), false);
  assert.equal(isInboundAuthorized('Bearer inbound-test-token', ''), false);
});

test('長い不正tokenでも例外なく拒否する', () => {
  assert.equal(isInboundAuthorized(`Bearer ${'x'.repeat(100_000)}`, 'short'), false);
});

const response = (payload: unknown, ok = true, status = 200): FetchResponse => ({
  ok,
  status,
  json: () => Promise.resolve(payload),
  text: () => Promise.resolve(JSON.stringify(payload)),
});

test('refresh token grantでaccess tokenを取得する', async () => {
  const requests: { url: string; init: FetchRequest }[] = [];
  const provider = createGoogleTokenProvider({
    clientId: 'client-id',
    clientSecret: 'client-secret',
    refreshToken: 'refresh-token',
    now: () => 1_000,
    fetchImpl: (url, init) => {
      requests.push({ url, init });
      return Promise.resolve(response({ access_token: 'access-token', expires_in: 3600 }));
    },
  });
  assert.equal(await provider(), 'access-token');
  assert.equal(requests.length, 1);
  assert.equal(requests[0]?.url, 'https://oauth2.googleapis.com/token');
  assert.equal(requests[0]?.init.method, 'POST');
  const body = requests[0]?.init.body ?? '';
  assert.match(body, /grant_type=refresh_token/);
  assert.match(body, /client_id=client-id/);
  assert.match(body, /client_secret=client-secret/);
  assert.match(body, /refresh_token=refresh-token/);
});

test('有効期限前はcacheし、期限後は更新する', async () => {
  let now = 0;
  let calls = 0;
  const provider = createGoogleTokenProvider({
    clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh', now: () => now,
    fetchImpl: () => {
      calls += 1;
      return Promise.resolve(response({ access_token: `token-${calls}`, expires_in: 3600 }));
    },
  });
  assert.equal(await provider(), 'token-1');
  now = 1_000;
  assert.equal(await provider(), 'token-1');
  now = 3_540_000;
  assert.equal(await provider(), 'token-2');
  assert.equal(calls, 2);
});

test('短命tokenはcacheせず、同時呼び出しは1回の更新にまとめる', async () => {
  let calls = 0;
  let release: (() => void) | undefined;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const provider = createGoogleTokenProvider({
    clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh', now: () => 0,
    fetchImpl: () => {
      calls += 1;
      return gate.then(() => response({ access_token: `token-${calls}`, expires_in: 30 }));
    },
  });
  const first = provider();
  const second = provider();
  release?.();
  assert.equal(await first, 'token-1');
  assert.equal(await second, 'token-1');
  assert.equal(calls, 1);
  assert.equal(await provider(), 'token-2');
  assert.equal(calls, 2);
});

test('上流errorと不正な応答を秘密値なしで拒否する', async () => {
  const cases = [
    () => Promise.resolve(response({ error: 'secret' }, false, 401)),
    () => Promise.resolve(response({ access_token: 1, expires_in: 3600 })),
    () => Promise.resolve(response({ access_token: 'token', expires_in: '3600' })),
    () => Promise.reject(new Error('refresh-token-secret')),
    () => Promise.resolve({ ok: true, status: 200, json: () => Promise.reject(new Error('bad-json-secret')), text: () => Promise.resolve('') }),
  ];
  for (const fetchImpl of cases) {
    const provider = createGoogleTokenProvider({
      clientId: 'id', clientSecret: 'secret', refreshToken: 'refresh', now: () => 0, fetchImpl,
    });
    await assert.rejects(provider(), (error: unknown) => {
      const message = error instanceof Error ? error.message : '';
      assert.equal(message.includes('secret'), false);
      assert.equal(message.includes('refresh-token'), false);
      return true;
    });
  }
});
