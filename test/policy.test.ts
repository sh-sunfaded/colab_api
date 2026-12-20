import test from 'node:test';
import assert from 'node:assert/strict';
import { isToolNameAllowed, readToolNames, writeToolNames, validateToolCall } from '../src/policy.ts';
import { executionId, runtimeName, sessionName, testPolicy, validRuntime } from './helpers.ts';

test('工具集合はGoogle公開referenceの10工具と一致する', () => {
  assert.deepEqual([...readToolNames].sort(), ['get_runtime', 'get_subscription', 'list_runtime_specs', 'list_runtimes', 'list_sessions']);
  assert.deepEqual([...writeToolNames].sort(), ['create_runtime', 'create_session', 'delete_runtime', 'delete_session', 'execute_code']);
});

test('write無効時はreadだけを許可する', () => {
  assert.equal(isToolNameAllowed('list_runtimes', false), true);
  assert.equal(isToolNameAllowed('execute_code', false), false);
  assert.equal(isToolNameAllowed('execute_code', true), true);
  assert.equal(validateToolCall('execute_code', { code: 'print(1)', executionId, session: sessionName }, testPolicy()).ok, false);
});

test('未知の工具と非objectの引数を拒否する', () => {
  assert.equal(isToolNameAllowed('unknown', true), false);
  assert.equal(validateToolCall('unknown', {}, testPolicy({ writeEnabled: true })).ok, false);
  assert.equal(validateToolCall('list_runtimes', null, testPolicy()).ok, false);
  assert.equal(validateToolCall('list_runtimes', [], testPolicy()).ok, false);
});

test('CPUのruntime作成を許可し、許可外のvariantとshapeを拒否する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('create_runtime', validRuntime(), enabled).ok, true);
  const gpu = validRuntime();
  gpu.runtime = { runtimeSpec: { variant: 'VARIANT_GPU', shape: 'SHAPE_STANDARD' } };
  assert.equal(validateToolCall('create_runtime', gpu, enabled).ok, false);
  const highmem = validRuntime();
  highmem.runtime = { runtimeSpec: { variant: 'VARIANT_CPU', shape: 'SHAPE_HIGHMEM' } };
  assert.equal(validateToolCall('create_runtime', highmem, enabled).ok, false);
});

test('create_runtimeのUUIDとIDを検査する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('create_runtime', { ...validRuntime(), requestId: 'bad' }, enabled).ok, false);
  assert.equal(validateToolCall('create_runtime', { ...validRuntime(), runtimeId: '../bad' }, enabled).ok, false);
  assert.equal(validateToolCall('create_runtime', { ...validRuntime(), runtimeId: 'runtime-2' }, enabled).ok, true);
  assert.equal(validateToolCall('create_runtime', { requestId: executionId }, enabled).ok, false);
});

test('create_sessionはparentを必須にし、省略可能なsessionIdを検査する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('create_session', { parent: runtimeName, sessionId: 'session-1' }, enabled).ok, true);
  assert.equal(validateToolCall('create_session', { parent: runtimeName }, enabled).ok, true);
  assert.equal(validateToolCall('create_session', { parent: runtimeName, sessionId: '../bad' }, enabled).ok, false);
  assert.equal(validateToolCall('create_session', { parent: '../bad', sessionId: 'session-1' }, enabled).ok, false);
  assert.equal(validateToolCall('create_session', { parent: runtimeName, sessionId: 'session-1', session: 1 }, enabled).ok, false);
});

test('execute_codeはUUIDと単一のtargetを必須にする', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('execute_code', { code: 'print(1)', executionId, session: sessionName }, enabled).ok, true);
  assert.equal(validateToolCall('execute_code', { code: 'print(1)', executionId, runtime: runtimeName }, enabled).ok, true);
  assert.equal(validateToolCall('execute_code', { code: 'print(1)', executionId }, enabled).ok, false);
  assert.equal(validateToolCall('execute_code', { code: 'print(1)', executionId, runtime: runtimeName, session: sessionName }, enabled).ok, false);
  assert.equal(validateToolCall('execute_code', { code: 'print(1)', executionId: 'bad', session: sessionName }, enabled).ok, false);
  assert.equal(validateToolCall('execute_code', { code: '', executionId, session: sessionName }, enabled).ok, false);
});

test('コード長は文字数ではなくUTF-8バイト数で制限する', () => {
  const enabled = testPolicy({ writeEnabled: true, maxCodeBytes: 4 });
  assert.equal(validateToolCall('execute_code', { code: 'aaaa', executionId, session: sessionName }, enabled).ok, true);
  assert.equal(validateToolCall('execute_code', { code: 'aaa', executionId, session: sessionName }, enabled).ok, true);
  assert.equal(validateToolCall('execute_code', { code: 'aaあ', executionId, session: sessionName }, enabled).ok, false);
});

test('read/deleteのresource nameを検査する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('get_runtime', { name: runtimeName }, testPolicy()).ok, true);
  assert.equal(validateToolCall('get_runtime', { name: '../bad' }, testPolicy()).ok, false);
  assert.equal(validateToolCall('list_sessions', { parent: runtimeName }, testPolicy()).ok, true);
  assert.equal(validateToolCall('list_sessions', {}, testPolicy()).ok, false);
  assert.equal(validateToolCall('delete_session', { name: sessionName }, enabled).ok, true);
  assert.equal(validateToolCall('delete_session', { name: runtimeName }, enabled).ok, false);
  assert.equal(validateToolCall('delete_runtime', { name: runtimeName, allowMissing: true }, enabled).ok, true);
  assert.equal(validateToolCall('delete_runtime', { name: runtimeName, allowMissing: 'true' }, enabled).ok, false);
});

test('引数なしのread工具を許可する', () => {
  for (const name of ['list_runtime_specs', 'list_runtimes', 'get_subscription']) {
    assert.equal(validateToolCall(name, {}, testPolicy()).ok, true);
  }
});

test('未知のtop-level/nested引数を転送前に拒否する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('list_runtimes', { unexpected: true }, enabled).ok, false);
  assert.equal(validateToolCall('create_runtime', { ...validRuntime(), unexpected: true }, enabled).ok, false);
  assert.equal(validateToolCall('create_runtime', {
    ...validRuntime(),
    runtime: { runtimeSpec: validRuntime().runtime.runtimeSpec, connectionInfo: { token: 'unexpected' } },
  }, enabled).ok, false);
  assert.equal(validateToolCall('create_runtime', {
    requestId: executionId,
    runtime: { runtimeSpec: { variant: 'VARIANT_CPU', shape: 'SHAPE_STANDARD', unexpected: true } },
  }, enabled).ok, false);
  assert.equal(validateToolCall('create_session', {
    parent: runtimeName,
    sessionId: 'session-1',
    session: { name: sessionName, unexpected: true },
  }, enabled).ok, false);
  assert.equal(validateToolCall('execute_code', {
    code: 'print(1)', executionId, session: sessionName, unexpected: true,
  }, enabled).ok, false);
  assert.equal(validateToolCall('delete_runtime', { name: runtimeName, unexpected: true }, enabled).ok, false);
});
