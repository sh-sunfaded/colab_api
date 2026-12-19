import test from 'node:test';
import assert from 'node:assert/strict';
import { createRuntime } from '../src/runtime.ts';
import type { RuntimeFetch } from '../src/runtime.ts';
import { baseEnv, testConfig } from './helpers.ts';
import { loadConfig } from '../src/config.ts';

test('runtimeはGoogle token更新とMCP clientを組み立てる', async () => {
  const calls: { url: string; body: string; headers: Record<string, string> }[] = [];
  const fetchImpl: RuntimeFetch = (url, init) => {
    calls.push({ url, body: init.body, headers: init.headers });
    if (url === 'https://oauth2.googleapis.com/token') {
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ access_token: 'google-access-token', expires_in: 3600 }),
        text: () => Promise.resolve(''),
      });
    }
    return Promise.resolve({
      ok: true,
      status: 200,
      json: () => Promise.resolve({}),
      text: () => Promise.resolve(JSON.stringify({
        jsonrpc: '2.0', id: 1,
        result: { runtimes: [{ connectionInfo: { token: 'runtime-secret', url: 'https://runtime.example.com' } }] },
      })),
    });
  };
  const lines: string[] = [];
  const runtime = createRuntime({
    config: loadConfig(baseEnv()),
    fetchImpl,
    now: () => 0,
    randomUUID: () => '792f9382-b643-4fcb-baed-74282a7a3a23',
    audit: (line) => lines.push(line),
  });
  const response = await runtime.handle({
    method: 'POST',
    headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_runtimes', arguments: {} } }),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.includes('runtime-secret'), false);
  assert.equal(response.body.includes('https://runtime.example.com'), true);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]?.url, 'https://oauth2.googleapis.com/token');
  assert.equal(calls[1]?.url, 'https://colaboratory.googleapis.com/mcp');
  assert.equal(calls[1]?.headers.authorization, 'Bearer google-access-token');
  assert.equal(calls[1]?.headers['x-goog-user-project'], 'project-id');
  assert.equal(lines[0]?.includes('google-access-token'), false);
  assert.equal(lines[0]?.includes('refresh-token'), false);
});

test('runtimeのpingは上流fetchを必要としない', async () => {
  let calls = 0;
  const fetchImpl: RuntimeFetch = () => {
    calls += 1;
    return Promise.reject(new Error('unused'));
  };
  const runtime = createRuntime({
    config: testConfig(), fetchImpl, now: () => 0, randomUUID: () => 'id', audit: () => undefined,
  });
  const response = await runtime.handle({
    method: 'POST',
    headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
    body: '{"jsonrpc":"2.0","id":1,"method":"ping"}',
  });
  assert.equal(response.status, 200);
  assert.equal(calls, 0);
});
