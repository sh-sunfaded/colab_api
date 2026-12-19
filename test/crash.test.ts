import test from 'node:test';
import assert from 'node:assert/strict';
import { handleMcpRequest } from '../src/mcp.ts';
import { handleHttpRequest } from '../src/entry.ts';
import { redactSecrets } from '../src/redact.ts';
import { isInboundAuthorized } from '../src/auth.ts';
import { testPolicy } from './helpers.ts';

test('深すぎる上流応答はcrashせずsanitized errorになる', async () => {
  let value: Record<string, unknown> = { safe: true };
  for (let index = 0; index < 100; index += 1) {
    value = { nested: value };
  }
  const response = await handleMcpRequest({
    request: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'list_runtimes', arguments: {} } },
    notification: false,
  }, {
    protocolVersion: '2026-07-28',
    serverVersion: '0.1.0',
    policy: testPolicy(),
    upstream: { send: () => Promise.resolve({ jsonrpc: '2.0', id: 1, result: value }) },
  });
  assert.equal(response?.error.code, -32603);
  assert.throws(() => redactSecrets(value), /depth/i);
});

test('上流例外のsecretはHTTP responseと監査の両方から除外される', async () => {
  const lines: string[] = [];
  const response = await handleHttpRequest({
    method: 'POST',
    headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
    body: '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_runtimes","arguments":{}}}',
  }, {
    config: {
      inboundToken: 'inbound-test-token',
      googleClientId: 'id', googleClientSecret: 'client-secret', googleRefreshToken: 'refresh-secret', googleProjectId: 'project',
      googleMcpUrl: 'https://example.com/mcp', googleProtocolVersion: '2026-07-28', googleTimeoutMs: 1000,
      writeEnabled: false, allowedVariants: ['VARIANT_CPU'], maxCodeBytes: 65_536, maxBodyBytes: 262_144, allowedOrigins: [],
    },
    upstream: { send: () => Promise.reject(new Error('refresh-secret client-secret')) },
    now: () => 1,
    randomUUID: () => '792f9382-b643-4fcb-baed-74282a7a3a23',
    audit: (line) => lines.push(line),
  });
  assert.equal(response.status, 200);
  assert.equal(response.body.includes('secret'), false);
  assert.equal(lines.join('\n').includes('secret'), false);
});

test('巨大headerと深いJSONでもプロセス外へ例外を漏らさない', async () => {
  assert.equal(isInboundAuthorized(`Bearer ${'x'.repeat(1_000_000)}`, 'expected'), false);
  const deep = `${'{"jsonrpc":"2.0","id":1,"method":"ping","params":'.repeat(1000)}null${'}'.repeat(1000)}`;
  const response = await handleHttpRequest({
    method: 'POST',
    headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
    body: deep,
  }, {
    config: {
      inboundToken: 'inbound-test-token',
      googleClientId: 'id', googleClientSecret: 'secret', googleRefreshToken: 'secret', googleProjectId: 'project',
      googleMcpUrl: 'https://example.com/mcp', googleProtocolVersion: '2026-07-28', googleTimeoutMs: 1000,
      writeEnabled: false, allowedVariants: ['VARIANT_CPU'], maxCodeBytes: 65_536, maxBodyBytes: 2_000_000, allowedOrigins: [],
    },
    upstream: { send: () => Promise.reject(new Error('unused')) },
    now: () => 1,
    randomUUID: () => 'id',
    audit: () => undefined,
  });
  assert.equal([200, 413, 500].includes(response.status), true);
});
