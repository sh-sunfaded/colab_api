import type { Config } from '../src/config.ts';
import type { Policy } from '../src/policy.ts';

export const executionId = '792f9382-b643-4fcb-baed-74282a7a3a23';
export const runtimeName = 'runtimes/runtime-1';
export const sessionName = 'runtimes/runtime-1/sessions/session-1';

export const baseEnv = (): Record<string, string> => ({
  COLAB_API_TOKEN: 'inbound-test-token',
  GOOGLE_CLIENT_ID: 'client-id',
  GOOGLE_CLIENT_SECRET: 'client-secret',
  GOOGLE_REFRESH_TOKEN: 'refresh-token',
  GOOGLE_PROJECT_ID: 'project-id',
});

export const testConfig = (overrides: Partial<Config> = {}): Config => ({
  inboundToken: 'inbound-test-token',
  googleClientId: 'client-id',
  googleClientSecret: 'client-secret',
  googleRefreshToken: 'refresh-token',
  googleProjectId: 'project-id',
  googleMcpUrl: 'https://colaboratory.googleapis.com/mcp',
  googleProtocolVersion: '2026-07-28',
  googleTimeoutMs: 60_000,
  writeEnabled: false,
  allowedVariants: ['VARIANT_CPU'],
  maxCodeBytes: 65_536,
  maxBodyBytes: 262_144,
  allowedOrigins: [],
  ...overrides,
});

export const testPolicy = (overrides: Partial<Policy> = {}): Policy => ({
  writeEnabled: false,
  allowedVariants: ['VARIANT_CPU'],
  maxCodeBytes: 65_536,
  ...overrides,
});

export const validRuntime = (): Record<string, unknown> => ({
  requestId: executionId,
  runtime: {
    runtimeSpec: {
      variant: 'VARIANT_CPU',
      shape: 'SHAPE_STANDARD',
    },
  },
});
