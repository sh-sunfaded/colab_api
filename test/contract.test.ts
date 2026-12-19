import test from 'node:test';
import assert from 'node:assert/strict';
import { readToolNames, writeToolNames, validateToolCall } from '../src/policy.ts';
import { executionId, runtimeName, sessionName, testPolicy, validRuntime } from './helpers.ts';

test('policyの工具集合は2026-11-20更新のGoogle公開MCP referenceと一致する', () => {
  const actual = [...readToolNames, ...writeToolNames].sort();
  const documented = [
    'create_runtime', 'create_session', 'delete_session', 'execute_code', 'get_subscription',
    'list_sessions', 'delete_runtime', 'get_runtime', 'list_runtimes', 'list_runtime_specs',
  ].sort();
  assert.deepEqual(actual, documented);
});

test('公開schemaのread/request必須項目をpolicyが強制する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('get_runtime', { name: runtimeName }, enabled).ok, true);
  assert.equal(validateToolCall('get_runtime', {}, enabled).ok, false);
  assert.equal(validateToolCall('list_sessions', { parent: runtimeName }, enabled).ok, true);
  assert.equal(validateToolCall('list_sessions', {}, enabled).ok, false);
  assert.equal(validateToolCall('create_session', { parent: runtimeName, sessionId: 'session-1' }, enabled).ok, true);
  assert.equal(validateToolCall('create_session', { parent: runtimeName }, enabled).ok, false);
  assert.equal(validateToolCall('delete_session', { name: sessionName }, enabled).ok, true);
  assert.equal(validateToolCall('delete_runtime', { name: runtimeName, allowMissing: false }, enabled).ok, true);
});

test('execute_codeの公開schema必須項目とtarget unionをpolicyが強制する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('execute_code', { code: '1 + 1', executionId, session: sessionName }, enabled).ok, true);
  assert.equal(validateToolCall('execute_code', { code: '1 + 1', executionId, runtime: runtimeName }, enabled).ok, true);
  assert.equal(validateToolCall('execute_code', { executionId, session: sessionName }, enabled).ok, false);
  assert.equal(validateToolCall('execute_code', { code: '1 + 1', session: sessionName }, enabled).ok, false);
  assert.equal(validateToolCall('execute_code', { code: '1 + 1', executionId, runtime: runtimeName, session: sessionName }, enabled).ok, false);
});

test('create_runtimeは公開specのCPU/STANDARDだけを既定で許可する', () => {
  const enabled = testPolicy({ writeEnabled: true });
  assert.equal(validateToolCall('create_runtime', validRuntime(), enabled).ok, true);
  assert.equal(validateToolCall('create_runtime', {
    requestId: executionId,
    runtime: { runtimeSpec: { variant: 'VARIANT_CPU', accelerator: 'CPU', shape: 'SHAPE_STANDARD' } },
  }, enabled).ok, true);
  assert.equal(validateToolCall('create_runtime', {
    requestId: executionId,
    runtime: { runtimeSpec: { variant: 'VARIANT_TPU', shape: 'SHAPE_STANDARD' } },
  }, enabled).ok, false);
  assert.equal(validateToolCall('create_runtime', {
    requestId: executionId,
    runtime: { runtimeSpec: { variant: 'VARIANT_CPU', shape: 'SHAPE_HIGHMEM' } },
  }, enabled).ok, false);
});
