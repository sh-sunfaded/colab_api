export type Config = {
  inboundToken: string;
  googleClientId: string;
  googleClientSecret: string;
  googleRefreshToken: string;
  googleProjectId: string;
  googleMcpUrl: string;
  googleProtocolVersion: string;
  googleTimeoutMs: number;
  writeEnabled: boolean;
  allowedVariants: readonly string[];
  maxCodeBytes: number;
  maxBodyBytes: number;
  allowedOrigins: readonly string[];
};

type Env = Record<string, string | undefined>;

const knownVariants: readonly string[] = ['VARIANT_CPU', 'VARIANT_GPU', 'VARIANT_TPU'];

const required = (env: Env, name: string): string => {
  const value = env[name]?.trim();
  if (value === undefined || value === '') {
    throw new Error(`Missing or empty configuration: ${name}`);
  }
  return value;
};

const parseBoolean = (env: Env, name: string, fallback: boolean): boolean => {
  const value = env[name];
  if (value === undefined || value === '') {
    return fallback;
  }
  if (value === 'true') {
    return true;
  }
  if (value === 'false') {
    return false;
  }
  throw new Error(`Invalid configuration: ${name}`);
};

const parseInteger = (
  env: Env,
  name: string,
  fallback: number,
  minimum: number,
  maximum: number,
): number => {
  const value = env[name];
  if (value === undefined || value === '') {
    return fallback;
  }
  if (!/^(0|[1-9][0-9]*)$/.test(value)) {
    throw new Error(`Invalid configuration: ${name}`);
  }
  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed < minimum || parsed > maximum) {
    throw new Error(`Invalid configuration: ${name}`);
  }
  return parsed;
};

const parseMcpUrl = (env: Env): string => {
  const value = env.GOOGLE_MCP_URL?.trim() || 'https://colaboratory.googleapis.com/mcp';
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.search !== '' || url.hash !== '') {
      throw new Error('Invalid configuration: GOOGLE_MCP_URL');
    }
    return url.toString();
  } catch {
    throw new Error('Invalid configuration: GOOGLE_MCP_URL');
  }
};

const parseProtocolVersion = (env: Env): string => {
  const value = env.GOOGLE_MCP_PROTOCOL_VERSION?.trim() || '2026-07-28';
  if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value)) {
    throw new Error('Invalid configuration: GOOGLE_MCP_PROTOCOL_VERSION');
  }
  return value;
};

const parseVariants = (env: Env): readonly string[] => {
  const value = env.COLAB_ALLOWED_VARIANTS;
  if (value === undefined) {
    return ['VARIANT_CPU'];
  }
  const variants = [...new Set(value.split(',').map((item) => item.trim()))];
  if (variants.length === 0 || variants.some((item) => !knownVariants.includes(item))) {
    throw new Error('Invalid configuration: COLAB_ALLOWED_VARIANTS');
  }
  return variants;
};

const parseOrigin = (value: string): string => {
  try {
    const url = new URL(value);
    const loopback = url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]';
    const protocolAllowed = url.protocol === 'https:' || (url.protocol === 'http:' && loopback);
    if (!protocolAllowed || url.username !== '' || url.password !== '' || url.pathname !== '/' || url.search !== '' || url.hash !== '') {
      throw new Error('Invalid configuration: ALLOWED_ORIGINS');
    }
    return url.origin;
  } catch {
    throw new Error('Invalid configuration: ALLOWED_ORIGINS');
  }
};

const parseOrigins = (env: Env): readonly string[] => {
  const value = env.ALLOWED_ORIGINS?.trim();
  if (value === undefined || value === '') {
    return [];
  }
  return [...new Set(value.split(',').map((item) => parseOrigin(item.trim())))];
};

export const loadConfig = (env: Env): Config => ({
  inboundToken: required(env, 'COLAB_API_TOKEN'),
  googleClientId: required(env, 'GOOGLE_CLIENT_ID'),
  googleClientSecret: required(env, 'GOOGLE_CLIENT_SECRET'),
  googleRefreshToken: required(env, 'GOOGLE_REFRESH_TOKEN'),
  googleProjectId: required(env, 'GOOGLE_PROJECT_ID'),
  googleMcpUrl: parseMcpUrl(env),
  googleProtocolVersion: parseProtocolVersion(env),
  googleTimeoutMs: parseInteger(env, 'GOOGLE_MCP_TIMEOUT_MS', 60_000, 1000, 600_000),
  writeEnabled: parseBoolean(env, 'COLAB_ENABLE_WRITE', false),
  allowedVariants: parseVariants(env),
  maxCodeBytes: parseInteger(env, 'COLAB_MAX_CODE_BYTES', 65_536, 1024, 1_048_576),
  maxBodyBytes: parseInteger(env, 'COLAB_MAX_BODY_BYTES', 262_144, 1024, 1_048_576),
  allowedOrigins: parseOrigins(env),
});
