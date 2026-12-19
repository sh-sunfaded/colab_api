import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { baseEnv } from './helpers.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const bundlePath = fileURLToPath(new URL('../api/mcp.ts', import.meta.url));

const build = (): void => {
  execFileSync(process.execPath, ['scripts/build.mjs'], { cwd: root, stdio: 'pipe' });
};

test('Vercelの静的buildを起動するpackage scriptを持たない', () => {
  const packageJson = readFileSync(new URL('../package.json', import.meta.url), 'utf8');
  assert.doesNotMatch(packageJson, /"(?:build|vercel-build|now-build)"\s*:/);
});

test('単一bundleを生成し、相対importなしで読み込める', async () => {
  build();
  const first = readFileSync(bundlePath, 'utf8');
  assert.doesNotMatch(first, /from\s*['"]\./);
  assert.doesNotMatch(first, /import\s*['"]\./);
  build();
  assert.equal(readFileSync(bundlePath, 'utf8'), first);
  const bundle = await import(`${pathToFileURL(bundlePath).href}?build-test=1`);
  assert.equal(typeof bundle.default, 'function');
  assert.equal(typeof bundle.handler, 'function');
});

test('生成bundleのdefault handlerがpingを処理する', async () => {
  build();
  const previous = new Map<string, string | undefined>();
  for (const [name, value] of Object.entries(baseEnv())) {
    previous.set(name, process.env[name]);
    process.env[name] = value;
  }
  try {
    const bundle = await import(`${pathToFileURL(bundlePath).href}?build-test=2`);
    const state: { status?: number; body?: string; headers: Record<string, string> } = { headers: {} };
    const response = {
      status: (code: number) => {
        state.status = code;
        return response;
      },
      setHeader: (name: string, value: string) => {
        state.headers[name] = value;
      },
      send: (body: string) => {
        state.body = body;
      },
      end: () => undefined,
    };
    await bundle.default({
      method: 'POST',
      headers: { authorization: 'Bearer inbound-test-token', 'content-type': 'application/json' },
      body: { jsonrpc: '2.0', id: 1, method: 'ping' },
    }, response);
    assert.equal(state.status, 200);
    assert.deepEqual(JSON.parse(state.body ?? '{}').result, {});
  } finally {
    for (const [name, value] of previous) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  }
});
