import test from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig } from '../src/config.ts';
import { baseEnv } from './helpers.ts';

test('必須設定が欠けている場合はフィールド名だけを示して拒否する', () => {
  for (const name of ['COLAB_API_TOKEN', 'GOOGLE_CLIENT_ID', 'GOOGLE_CLIENT_SECRET', 'GOOGLE_REFRESH_TOKEN', 'GOOGLE_PROJECT_ID']) {
    const env = baseEnv();
    delete env[name];
    assert.throws(() => loadConfig(env), new RegExp(name));
  }
});

test('最小設定ではwrite無効とCPUのみを既定にする', () => {
  const config = loadConfig(baseEnv());
  assert.equal(config.writeEnabled, false);
  assert.deepEqual(config.allowedVariants, ['VARIANT_CPU']);
  assert.equal(config.googleMcpUrl, 'https://colaboratory.googleapis.com/mcp');
  assert.equal(config.googleProtocolVersion, '2026-07-28');
  assert.equal(config.googleTimeoutMs, 60_000);
  assert.equal(config.maxCodeBytes, 65_536);
  assert.equal(config.maxBodyBytes, 262_144);
});

test('空の必須値と不正なbooleanを拒否する', () => {
  assert.throws(() => loadConfig({ ...baseEnv(), COLAB_API_TOKEN: ' ' }), /COLAB_API_TOKEN/);
  assert.throws(() => loadConfig({ ...baseEnv(), COLAB_ENABLE_WRITE: 'yes' }), /COLAB_ENABLE_WRITE/);
  assert.equal(loadConfig({ ...baseEnv(), COLAB_ENABLE_WRITE: 'true' }).writeEnabled, true);
  assert.equal(loadConfig({ ...baseEnv(), COLAB_ENABLE_WRITE: 'false' }).writeEnabled, false);
});

test('variant allowlistは公開済みの具体variantだけを受け付ける', () => {
  const config = loadConfig({ ...baseEnv(), COLAB_ALLOWED_VARIANTS: 'VARIANT_CPU,VARIANT_GPU,VARIANT_CPU' });
  assert.deepEqual(config.allowedVariants, ['VARIANT_CPU', 'VARIANT_GPU']);
  assert.throws(() => loadConfig({ ...baseEnv(), COLAB_ALLOWED_VARIANTS: 'VARIANT_UNSPECIFIED' }), /COLAB_ALLOWED_VARIANTS/);
  assert.throws(() => loadConfig({ ...baseEnv(), COLAB_ALLOWED_VARIANTS: '' }), /COLAB_ALLOWED_VARIANTS/);
});

test('数値配置は整数と範囲を検査する', () => {
  assert.equal(loadConfig({ ...baseEnv(), GOOGLE_MCP_TIMEOUT_MS: '1000' }).googleTimeoutMs, 1000);
  assert.equal(loadConfig({ ...baseEnv(), GOOGLE_MCP_TIMEOUT_MS: '600000' }).googleTimeoutMs, 600_000);
  assert.throws(() => loadConfig({ ...baseEnv(), GOOGLE_MCP_TIMEOUT_MS: '999' }), /GOOGLE_MCP_TIMEOUT_MS/);
  assert.throws(() => loadConfig({ ...baseEnv(), GOOGLE_MCP_TIMEOUT_MS: '1.5' }), /GOOGLE_MCP_TIMEOUT_MS/);
  assert.throws(() => loadConfig({ ...baseEnv(), COLAB_MAX_CODE_BYTES: '0' }), /COLAB_MAX_CODE_BYTES/);
  assert.throws(() => loadConfig({ ...baseEnv(), COLAB_MAX_BODY_BYTES: '1048577' }), /COLAB_MAX_BODY_BYTES/);
});

test('Google MCP URLはcredentialなしのHTTPSのみ許可する', () => {
  assert.equal(loadConfig({ ...baseEnv(), GOOGLE_MCP_URL: 'https://example.com/mcp' }).googleMcpUrl, 'https://example.com/mcp');
  for (const url of ['http://example.com/mcp', 'https://user:pass@example.com/mcp', 'https://example.com/mcp?x=1', 'not-a-url']) {
    assert.throws(() => loadConfig({ ...baseEnv(), GOOGLE_MCP_URL: url }), /GOOGLE_MCP_URL/);
  }
});

test('protocol versionは日付形式だけを受け付ける', () => {
  assert.equal(loadConfig({ ...baseEnv(), GOOGLE_MCP_PROTOCOL_VERSION: '2025-06-18' }).googleProtocolVersion, '2025-06-18');
  assert.throws(() => loadConfig({ ...baseEnv(), GOOGLE_MCP_PROTOCOL_VERSION: 'latest' }), /GOOGLE_MCP_PROTOCOL_VERSION/);
});

test('Origin allowlistはHTTPSとloopbackだけを受け付ける', () => {
  const config = loadConfig({
    ...baseEnv(),
    ALLOWED_ORIGINS: 'https://chat.example.com,http://localhost:3000,http://127.0.0.1:8080,https://chat.example.com',
  });
  assert.deepEqual(config.allowedOrigins, ['https://chat.example.com', 'http://localhost:3000', 'http://127.0.0.1:8080']);
  for (const origin of ['http://example.com', 'https://example.com/path', 'https://user@example.com', 'null']) {
    assert.throws(() => loadConfig({ ...baseEnv(), ALLOWED_ORIGINS: origin }), /ALLOWED_ORIGINS/);
  }
});
