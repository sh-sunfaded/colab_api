export type Policy = {
  writeEnabled: boolean;
  allowedVariants: readonly string[];
  maxCodeBytes: number;
};

export type PolicyResult =
  | { ok: true; arguments: Record<string, unknown> }
  | { ok: false; error: string };

export const readToolNames: readonly string[] = [
  'list_runtime_specs',
  'list_runtimes',
  'get_runtime',
  'list_sessions',
  'get_subscription',
];

export const writeToolNames: readonly string[] = [
  'create_runtime',
  'create_session',
  'execute_code',
  'delete_session',
  'delete_runtime',
];

const uuidPattern = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const runtimePattern = /^runtimes\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const sessionPattern = /^runtimes\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}\/sessions\/[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const encoder = new TextEncoder();

const readArgumentKeys: Record<string, readonly string[]> = {
  list_runtime_specs: [],
  list_runtimes: [],
  get_subscription: [],
  get_runtime: ['name'],
  list_sessions: ['parent'],
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isUuid = (value: unknown): value is string => typeof value === 'string' && uuidPattern.test(value);
const isId = (value: unknown): value is string => typeof value === 'string' && idPattern.test(value);
const isRuntimeName = (value: unknown): value is string => typeof value === 'string' && runtimePattern.test(value);
const isSessionName = (value: unknown): value is string => typeof value === 'string' && sessionPattern.test(value);

const failure = (error: string): PolicyResult => ({ ok: false, error });
const success = (args: Record<string, unknown>): PolicyResult => ({ ok: true, arguments: args });

const hasOnlyKeys = (value: Record<string, unknown>, allowed: readonly string[]): boolean => (
  Object.keys(value).every((key) => allowed.includes(key))
);

const rejectUnknownKeys = (
  value: Record<string, unknown>,
  allowed: readonly string[],
  label: string,
): PolicyResult | undefined => (
  hasOnlyKeys(value, allowed) ? undefined : failure(`${label} has unknown arguments`)
);

export const isToolNameAllowed = (name: string, writeEnabled: boolean): boolean => (
  readToolNames.includes(name) || (writeEnabled && writeToolNames.includes(name))
);

const validateCreateRuntime = (args: Record<string, unknown>, policy: Policy): PolicyResult => {
  const unknown = rejectUnknownKeys(args, ['runtime', 'requestId', 'runtimeId'], 'create_runtime');
  if (unknown) {
    return unknown;
  }
  if (!isUuid(args.requestId)) {
    return failure('create_runtime requires a UUID requestId');
  }
  if (args.runtimeId !== undefined && !isId(args.runtimeId)) {
    return failure('create_runtime has an invalid runtimeId');
  }
  if (!isRecord(args.runtime) || !isRecord(args.runtime.runtimeSpec)) {
    return failure('create_runtime requires runtime.runtimeSpec');
  }
  const runtimeUnknown = rejectUnknownKeys(args.runtime, ['runtimeSpec'], 'create_runtime runtime');
  if (runtimeUnknown) {
    return runtimeUnknown;
  }
  const spec = args.runtime.runtimeSpec;
  const specUnknown = rejectUnknownKeys(spec, ['variant', 'accelerator', 'shape'], 'create_runtime runtimeSpec');
  if (specUnknown) {
    return specUnknown;
  }
  if (typeof spec.variant !== 'string' || !policy.allowedVariants.includes(spec.variant)) {
    return failure('create_runtime variant is not allowed');
  }
  if (spec.shape !== 'SHAPE_STANDARD') {
    return failure('create_runtime shape is not allowed');
  }
  if (spec.accelerator !== undefined && !isId(spec.accelerator)) {
    return failure('create_runtime accelerator is invalid');
  }
  return success(args);
};

const validateCreateSession = (args: Record<string, unknown>): PolicyResult => {
  const unknown = rejectUnknownKeys(args, ['parent', 'sessionId', 'session'], 'create_session');
  if (unknown) {
    return unknown;
  }
  if (!isRuntimeName(args.parent)) {
    return failure('create_session has an invalid parent');
  }
  if (args.sessionId !== undefined && !isId(args.sessionId)) {
    return failure('create_session has an invalid sessionId');
  }
  if (args.session !== undefined && !isRecord(args.session)) {
    return failure('create_session has an invalid session');
  }
  if (isRecord(args.session)) {
    const sessionUnknown = rejectUnknownKeys(args.session, ['name'], 'create_session session');
    if (sessionUnknown) {
      return sessionUnknown;
    }
    if (args.session.name !== undefined && !isSessionName(args.session.name)) {
      return failure('create_session has an invalid session name');
    }
  }
  return success(args);
};

const validateExecuteCode = (args: Record<string, unknown>, policy: Policy): PolicyResult => {
  const unknown = rejectUnknownKeys(args, ['code', 'executionId', 'runtime', 'session'], 'execute_code');
  if (unknown) {
    return unknown;
  }
  if (typeof args.code !== 'string' || args.code === '') {
    return failure('execute_code requires non-empty code');
  }
  if (encoder.encode(args.code).length > policy.maxCodeBytes) {
    return failure('execute_code code is too large');
  }
  if (!isUuid(args.executionId)) {
    return failure('execute_code requires a UUID executionId');
  }
  const hasRuntime = args.runtime !== undefined;
  const hasSession = args.session !== undefined;
  if (hasRuntime === hasSession) {
    return failure('execute_code requires exactly one target');
  }
  if (hasRuntime && !isRuntimeName(args.runtime)) {
    return failure('execute_code has an invalid runtime');
  }
  if (hasSession && !isSessionName(args.session)) {
    return failure('execute_code has an invalid session');
  }
  return success(args);
};

const validateRead = (name: string, args: Record<string, unknown>): PolicyResult => {
  const unknown = rejectUnknownKeys(args, readArgumentKeys[name] ?? [], name);
  if (unknown) {
    return unknown;
  }
  if (name === 'get_runtime' && !isRuntimeName(args.name)) {
    return failure('get_runtime has an invalid name');
  }
  if (name === 'list_sessions' && !isRuntimeName(args.parent)) {
    return failure('list_sessions has an invalid parent');
  }
  return success(args);
};

const validateWrite = (name: string, args: Record<string, unknown>, policy: Policy): PolicyResult => {
  if (name === 'create_runtime') {
    return validateCreateRuntime(args, policy);
  }
  if (name === 'create_session') {
    return validateCreateSession(args);
  }
  if (name === 'execute_code') {
    return validateExecuteCode(args, policy);
  }
  if (name === 'delete_session') {
    const unknown = rejectUnknownKeys(args, ['name'], name);
    if (unknown) {
      return unknown;
    }
    return isSessionName(args.name) ? success(args) : failure('delete_session has an invalid name');
  }
  if (name === 'delete_runtime') {
    const unknown = rejectUnknownKeys(args, ['name', 'allowMissing'], name);
    if (unknown) {
      return unknown;
    }
    if (!isRuntimeName(args.name)) {
      return failure('delete_runtime has an invalid name');
    }
    if (args.allowMissing !== undefined && typeof args.allowMissing !== 'boolean') {
      return failure('delete_runtime allowMissing must be boolean');
    }
    return success(args);
  }
  return failure('Tool is not allowed');
};

export const validateToolCall = (name: string, args: unknown, policy: Policy): PolicyResult => {
  if (!isRecord(args)) {
    return failure('Tool arguments must be an object');
  }
  if (readToolNames.includes(name)) {
    return validateRead(name, args);
  }
  if (writeToolNames.includes(name)) {
    if (!policy.writeEnabled) {
      return failure('Write tools are disabled');
    }
    return validateWrite(name, args, policy);
  }
  return failure('Tool is not allowed');
};
