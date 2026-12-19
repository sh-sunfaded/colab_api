import test from 'node:test';
import assert from 'node:assert/strict';
import { redactSecrets } from '../src/redact.ts';

test('nested runtime tokenとOAuth系secretを再帰的に除去する', () => {
  const redacted = redactSecrets({
    name: runtimeNameForTest(),
    connectionInfo: { token: 'runtime-secret', url: 'https://runtime.example.com', expireTime: 'later' },
    nested: [{ access_token: 'access', refreshToken: 'refresh', client_secret: 'secret', safe: 'value' }],
    authorization: 'Bearer secret',
  });
  assert.deepEqual(redacted, {
    name: runtimeNameForTest(),
    connectionInfo: { url: 'https://runtime.example.com', expireTime: 'later' },
    nested: [{ safe: 'value' }],
  });
});

const runtimeNameForTest = (): string => 'runtimes/runtime-1';

test('secretらしいkeyでも通常のtextは保持する', () => {
  assert.deepEqual(redactSecrets({ tokenizer: 'plain', tokenCount: 3, text: 'token' }), {
    tokenizer: 'plain', tokenCount: 3, text: 'token',
  });
});

test('危険なkeyとcycleを拒否する', () => {
  assert.throws(() => redactSecrets({ ['__proto__']: { polluted: true } }), /unsafe/i);
  assert.throws(() => redactSecrets({ constructor: 'bad' }), /unsafe/i);
  const cyclic: Record<string, unknown> = {};
  cyclic.self = cyclic;
  assert.throws(() => redactSecrets(cyclic), /cyclic/i);
});

test('深すぎる構造を拒否し、繰り返し参照はcycleとみなさない', () => {
  let value: Record<string, unknown> = { safe: true };
  for (let index = 0; index < 30; index += 1) {
    value = { nested: value };
  }
  assert.throws(() => redactSecrets(value), /depth/i);
  const shared = { safe: true };
  assert.deepEqual(redactSecrets({ first: shared, second: shared }), { first: { safe: true }, second: { safe: true } });
});

test('primitiveとarrayを保持する', () => {
  assert.deepEqual(redactSecrets({ values: [1, 'two', null, { token: 'x', ok: true }] }), {
    values: [1, 'two', null, { ok: true }],
  });
});
