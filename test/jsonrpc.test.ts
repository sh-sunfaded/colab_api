import test from 'node:test';
import assert from 'node:assert/strict';
import { errorResponse, parseJsonRpc, resultResponse } from '../src/jsonrpc.ts';

test('valid request and notification are parsed', () => {
  const request = parseJsonRpc('{"jsonrpc":"2.0","id":1,"method":"ping"}');
  assert.equal(request.ok, true);
  if (request.ok) {
    assert.equal(request.value.notification, false);
    assert.equal(request.value.request.id, 1);
  }
  const notification = parseJsonRpc('{"jsonrpc":"2.0","method":"notifications/initialized"}');
  assert.equal(notification.ok, true);
  if (notification.ok) {
    assert.equal(notification.value.notification, true);
  }
});

test('malformed JSON returns parse error', () => {
  const parsed = parseJsonRpc('{');
  assert.equal(parsed.ok, false);
  if (!parsed.ok) {
    assert.equal(parsed.response.error.code, -32700);
    assert.equal(parsed.response.id, null);
  }
});

test('batch and invalid request shapes are rejected', () => {
  for (const text of ['[]', 'null', '{"jsonrpc":"1.0","id":1,"method":"ping"}', '{"jsonrpc":"2.0","id":{},"method":"ping"}', '{"jsonrpc":"2.0","id":1,"method":""}']) {
    const parsed = parseJsonRpc(text);
    assert.equal(parsed.ok, false, text);
    if (!parsed.ok) {
      assert.equal(parsed.response.error.code, -32600);
    }
  }
});

test('string, zero, and null ids are preserved', () => {
  for (const id of ['abc', 0, null]) {
    const parsed = parseJsonRpc(JSON.stringify({ jsonrpc: '2.0', id, method: 'ping' }));
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.value.request.id, id);
      assert.equal(parsed.value.notification, false);
    }
  }
});

test('response helpers preserve id and error data shape', () => {
  assert.deepEqual(resultResponse('id-1', { ok: true }), { jsonrpc: '2.0', id: 'id-1', result: { ok: true } });
  assert.deepEqual(errorResponse(null, -32601, 'Method not found'), {
    jsonrpc: '2.0', id: null, error: { code: -32601, message: 'Method not found' },
  });
});
