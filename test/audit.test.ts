import test from 'node:test';
import assert from 'node:assert/strict';
import { formatAuditLine } from '../src/audit.ts';
import type { AuditInput } from '../src/audit.ts';

test('監査は許可したfieldだけを1行で出力する', () => {
  const line = formatAuditLine({
    requestId: '792f9382-b643-4fcb-baed-74282a7a3a23',
    method: 'tools/call',
    toolName: 'list_runtimes',
    outcome: 'success',
    durationMs: 12,
    errorKind: '-',
  });
  assert.equal(line, '792f9382-b643-4fcb-baed-74282a7a3a23 tools/call list_runtimes success 12 -');
  assert.equal(line.includes('\n'), false);
});

test('監査fieldの改行と不正な所要時間を拒否する', () => {
  const valid: AuditInput = {
    requestId: 'id-1',
    method: 'ping',
    toolName: '-',
    outcome: 'error',
    durationMs: 0,
    errorKind: 'invalid_jsonrpc',
  };
  assert.throws(() => formatAuditLine({ ...valid, method: 'ping\nsecret' }), /method/);
  assert.throws(() => formatAuditLine({ ...valid, toolName: 'bad name' }), /toolName/);
  assert.throws(() => formatAuditLine({ ...valid, durationMs: -1 }), /durationMs/);
  assert.throws(() => formatAuditLine({ ...valid, durationMs: Number.NaN }), /durationMs/);
});
