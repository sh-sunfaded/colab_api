const maxDepth = 20;
const dangerousKeys = new Set(['__proto__', 'prototype', 'constructor']);
const sensitiveKeys = new Set([
  'token',
  'accesstoken',
  'refreshtoken',
  'clientsecret',
  'authorization',
  'proxytoken',
  'xcolabruntimeproxytoken',
]);

const normalizeKey = (key: string): string => key.toLowerCase().replace(/[-_]/g, '');

const redactValue = (value: unknown, depth: number, stack: Set<object>): unknown => {
  if (typeof value !== 'object' || value === null) {
    return value;
  }
  if (depth > maxDepth) {
    throw new Error('Redaction depth exceeded');
  }
  if (stack.has(value)) {
    throw new Error('Cyclic object cannot be redacted');
  }
  stack.add(value);
  try {
    if (Array.isArray(value)) {
      return value.map((item) => redactValue(item, depth + 1, stack));
    }
    const result: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      if (dangerousKeys.has(key)) {
        throw new Error('Unsafe key cannot be redacted');
      }
      if (sensitiveKeys.has(normalizeKey(key))) {
        continue;
      }
      result[key] = redactValue(item, depth + 1, stack);
    }
    return result;
  } finally {
    stack.delete(value);
  }
};

export const redactSecrets = (value: unknown): unknown => redactValue(value, 0, new Set<object>());
