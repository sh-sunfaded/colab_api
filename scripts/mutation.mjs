import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const mutants = [
  { name: 'inbound auth always rejects', file: 'auth.ts', find: 'return timingSafeEqual(digest(token), digest(expectedToken));', replace: 'return false;' },
  { name: 'write defaults open', file: 'config.ts', find: "parseBoolean(env, 'COLAB_ENABLE_WRITE', false)", replace: "parseBoolean(env, 'COLAB_ENABLE_WRITE', true)" },
  { name: 'CPU default becomes GPU', file: 'config.ts', find: "return ['VARIANT_CPU'];", replace: "return ['VARIANT_GPU'];" },
  { name: 'body limit increased', file: 'config.ts', find: "parseInteger(env, 'COLAB_MAX_BODY_BYTES', 262_144, 1024, 1_048_576)", replace: "parseInteger(env, 'COLAB_MAX_BODY_BYTES', 1_048_576, 1024, 1_048_576)" },
  { name: 'write policy inverted', file: 'policy.ts', find: 'if (!policy.writeEnabled) {', replace: 'if (policy.writeEnabled) {' },
  { name: 'unknown argument allowlist removed', file: 'policy.ts', find: 'Object.keys(value).every((key) => allowed.includes(key))', replace: 'true' },
  { name: 'UUID check removed', file: 'policy.ts', find: "typeof value === 'string' && uuidPattern.test(value)", replace: "typeof value === 'string'" },
  { name: 'execute target check inverted', file: 'policy.ts', find: 'if (hasRuntime === hasSession) {', replace: 'if (hasRuntime !== hasSession) {' },
  { name: 'code length comparison inverted', file: 'policy.ts', find: 'if (encoder.encode(args.code).length > policy.maxCodeBytes) {', replace: 'if (encoder.encode(args.code).length < policy.maxCodeBytes) {' },
  { name: 'runtime name check removed', file: 'policy.ts', find: "typeof value === 'string' && runtimePattern.test(value)", replace: "typeof value === 'string'" },
  { name: 'JSON parse error code changed', file: 'jsonrpc.ts', find: "errorResponse(null, -32700, 'Parse error')", replace: "errorResponse(null, -32600, 'Parse error')" },
  { name: 'unknown method code changed', file: 'mcp.ts', find: "return errorResponse(id, -32601, 'Method not found');", replace: "return errorResponse(id, -32600, 'Method not found');" },
  { name: 'tool policy result inverted', file: 'mcp.ts', find: 'if (!validated.ok) {', replace: 'if (validated.ok) {' },
  { name: 'tool result redaction removed', file: 'mcp.ts', find: 'return resultResponse(id, redactSecrets(forwarded.result));', replace: 'return resultResponse(id, forwarded.result);' },
  { name: 'tool list allowlist removed', file: 'mcp.ts', find: 'if (isToolNameAllowed(tool.name, options.policy.writeEnabled)) {', replace: 'if (true) {' },
  { name: 'Google authorization removed', file: 'google.ts', find: 'authorization: `Bearer ${accessToken}`', replace: "authorization: ''" },
  { name: 'Google project header removed', file: 'google.ts', find: "'x-goog-user-project': options.projectId", replace: "'x-goog-user-project': ''" },
  { name: 'timeout error suppressed', file: 'google.ts', find: "if (timedOut) {\n            throw new Error('Google MCP request timed out');\n          }\n          throw new Error('Google MCP request failed');", replace: "if (false) {\n            throw new Error('Google MCP request timed out');\n          }\n          throw new Error('Google MCP request failed');" },
  { name: 'unrelated terminal accepted', file: 'google.ts', find: 'if (matching.length !== 1 || unrelated.length > 0) {', replace: 'if (matching.length !== 1) {' },
  { name: 'secret redaction removed', file: 'redact.ts', find: 'if (sensitiveKeys.has(normalizeKey(key))) {', replace: 'if (false) {' },
  { name: 'depth limit removed', file: 'redact.ts', find: 'if (depth > maxDepth) {', replace: 'if (false) {' },
  { name: 'HTTP auth removed', file: 'entry.ts', find: 'if (authorizationHeader.invalid || authorizationHeader.values.length !== 1 || !isInboundAuthorized(authorization, config.inboundToken)) {', replace: 'if (false) {' },
  { name: 'HTTP body limit inverted', file: 'entry.ts', find: 'if (encoder.encode(request.body).length > config.maxBodyBytes) {', replace: 'if (encoder.encode(request.body).length < config.maxBodyBytes) {' },
  { name: 'Origin check removed', file: 'entry.ts', find: 'if (originHeader.invalid || originHeader.values.length > 1 || (', replace: 'if (false || originHeader.values.length > 1 || (' },
  { name: 'Vercel parsed body dropped', file: 'vercel.ts', find: "return JSON.stringify(body) ?? '';", replace: "return '';" },
  { name: 'Vercel missing-config method fallback removed', file: 'vercel.ts', find: 'result = isSupportedMethod(request.method) ? internalServerError() : methodNotAllowed();', replace: 'result = internalServerError();' },
];

let killed = 0;
let infrastructureErrors = 0;
for (const mutant of mutants) {
  const temporary = mkdtempSync(path.join(tmpdir(), 'colab-api-mutation-'));
  try {
    for (const entry of ['src', 'test', 'scripts', 'api', 'package.json']) {
      cpSync(path.join(root, entry), path.join(temporary, entry), { recursive: true });
    }
    const target = path.join(temporary, 'src', mutant.file);
    const source = readFileSync(target, 'utf8');
    const occurrences = source.split(mutant.find).length - 1;
    if (occurrences !== 1) {
      throw new Error(`Mutant ${mutant.name} matched ${occurrences} times`);
    }
    writeFileSync(target, source.replace(mutant.find, mutant.replace));
    const tests = readdirSync(path.join(temporary, 'test'))
      .filter((name) => name.endsWith('.test.ts'))
      .sort()
      .map((name) => path.join('test', name));
    const result = spawnSync(process.execPath, ['--test', ...tests], {
      cwd: temporary,
      encoding: 'utf8',
      timeout: 30_000,
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    if (result.error !== undefined && result.error.code !== 'ETIMEDOUT') {
      throw result.error;
    }
    const survived = result.status === 0;
    if (survived) {
      console.log(`SURVIVED ${mutant.name}`);
    } else {
      killed += 1;
      console.log(`KILLED   ${mutant.name}`);
    }
  } catch (error) {
    infrastructureErrors += 1;
    console.error(`ERROR    ${mutant.name}: ${error instanceof Error ? error.message : 'unknown'}`);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

const score = (killed / mutants.length) * 100;
console.log(`Mutation score: ${score.toFixed(2)}% (${killed}/${mutants.length}), infrastructure errors: ${infrastructureErrors}`);
if (score < 70 || infrastructureErrors > 0) {
  process.exitCode = 1;
}
