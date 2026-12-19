import test from 'node:test';
import assert from 'node:assert/strict';
import { parseJsonRpc } from '../src/jsonrpc.ts';
import { normalizeGoogleResponse } from '../src/google.ts';
import { handleHttpRequest } from '../src/entry.ts';
import { testConfig } from './helpers.ts';

const randomSource = (seed: number): (() => number) => {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 4_294_967_296;
  };
};

const randomText = (random: () => number, length: number): string => {
  const alphabet = '{}[],:"\\abcdef0123\n\r\t';
  let text = '';
  for (let index = 0; index < length; index += 1) {
    text += alphabet[Math.floor(random() * alphabet.length)];
  }
  return text;
};

test('不正JSONのdeterministic fuzzで例外を漏らさない', () => {
  const random = randomSource(1);
  for (let index = 0; index < 500; index += 1) {
    const parsed = parseJsonRpc(randomText(random, Math.floor(random() * 100)));
    assert.equal(typeof parsed.ok, 'boolean');
    if (!parsed.ok) {
      assert.equal(parsed.response.jsonrpc, '2.0');
      assert.equal([-32700, -32600].includes(parsed.response.error.code), true);
    }
  }
});

test('壊れたSSEのdeterministic fuzzはsanitized errorか値を返す', () => {
  const random = randomSource(2);
  for (let index = 0; index < 300; index += 1) {
    const text = `data: ${randomText(random, Math.floor(random() * 100))}\n\n`;
    try {
      const value = normalizeGoogleResponse(text, 1);
      assert.equal(typeof value === 'object', true);
    } catch (error) {
      assert.equal(error instanceof Error, true);
      assert.match((error instanceof Error ? error.message : ''), /Invalid Google MCP response/);
    }
  }
});

test('HTTP入口の不正input fuzzは範囲内のresponseを返す', async () => {
  const random = randomSource(3);
  const methods = ['GET', 'POST', 'DELETE', 'OPTIONS', 'BAD\nMETHOD'];
  for (let index = 0; index < 150; index += 1) {
    const response = await handleHttpRequest({
      method: methods[Math.floor(random() * methods.length)] ?? 'POST',
      headers: {
        authorization: random() > 0.5 ? 'Bearer inbound-test-token' : 'Bearer wrong',
        'content-type': random() > 0.5 ? 'application/json' : 'text/plain',
        origin: random() > 0.8 ? ['https://chat.example.com'] : undefined,
      },
      body: randomText(random, Math.floor(random() * 200)),
    }, {
      config: testConfig({ allowedOrigins: ['https://chat.example.com'], maxBodyBytes: 1024 }),
      upstream: { send: () => Promise.reject(new Error('fuzz-secret')) },
      now: () => 1,
      randomUUID: () => '792f9382-b643-4fcb-baed-74282a7a3a23',
      audit: () => undefined,
    });
    assert.equal([200, 202, 204, 401, 403, 405, 413, 415, 500].includes(response.status), true);
    assert.equal(typeof response.body, 'string');
    assert.equal(response.body.includes('fuzz-secret'), false);
  }
});
