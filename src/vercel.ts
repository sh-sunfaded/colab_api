import { randomUUID } from 'node:crypto';
import { loadConfig } from './config.ts';
import { createRuntime } from './runtime.ts';
import type { Runtime, RuntimeFetch } from './runtime.ts';
import type { HttpResponse } from './entry.ts';

export type VercelRequest = {
  method?: string;
  headers: Record<string, string | string[] | undefined>;
  body?: unknown;
};

export type VercelResponse = {
  status: (code: number) => VercelResponse;
  setHeader: (name: string, value: string) => void;
  send: (body: string) => void;
  end: () => void;
};

export type NativeFetchResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
};

export type NativeFetch = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
    signal?: AbortSignal;
  },
) => Promise<NativeFetchResponse>;

export type VercelHandlerOptions = {
  env: Record<string, string | undefined>;
  fetchImpl: NativeFetch;
  now?: () => number;
  randomUUID?: () => string;
  audit?: (line: string) => void;
};

const systemNow = (): number => performance.timeOrigin + performance.now();

export const createNativeFetch = (fetchImpl: NativeFetch): RuntimeFetch => async (url, init) => {
  const response = await fetchImpl(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  });
  return {
    ok: response.ok,
    status: response.status,
    json: () => response.json(),
    text: () => response.text(),
  };
};

const bodyText = (body: unknown): string => {
  if (typeof body === 'string') {
    return body;
  }
  if (body === undefined) {
    return '';
  }
  return JSON.stringify(body) ?? '';
};

const isSupportedMethod = (method: string | undefined): boolean => (
  method === 'POST' || method === 'OPTIONS'
);

const methodNotAllowed = (): HttpResponse => ({
  status: 405,
  headers: {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    vary: 'origin',
    allow: 'POST, OPTIONS',
  },
  body: '{"error":"Method Not Allowed"}',
});

const internalServerError = (): HttpResponse => ({
  status: 500,
  headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
  body: '{"error":"Internal Server Error"}',
});

export const createVercelHandler = (
  options: VercelHandlerOptions,
): ((request: VercelRequest, response: VercelResponse) => Promise<void>) => {
  let cachedRuntime: Runtime | undefined;
  const getRuntime = (): Runtime => {
    if (cachedRuntime === undefined) {
      cachedRuntime = createRuntime({
        config: loadConfig(options.env),
        fetchImpl: createNativeFetch(options.fetchImpl),
        now: options.now ?? systemNow,
        randomUUID: options.randomUUID ?? randomUUID,
        audit: options.audit ?? ((line) => console.log(line)),
      });
    }
    return cachedRuntime;
  };

  return async (request: VercelRequest, response: VercelResponse): Promise<void> => {
    let result: HttpResponse = internalServerError();
    let runtime: Runtime | undefined;
    try {
      runtime = getRuntime();
    } catch {
      result = isSupportedMethod(request.method) ? internalServerError() : methodNotAllowed();
    }
    if (runtime !== undefined) {
      try {
        result = await runtime.handle({
          method: request.method ?? '',
          headers: request.headers,
          body: bodyText(request.body),
        });
      } catch {
        result = internalServerError();
      }
    }
    for (const [name, value] of Object.entries(result.headers)) {
      response.setHeader(name, value);
    }
    response.status(result.status);
    if (result.body === '') {
      response.end();
    } else {
      response.send(result.body);
    }
  };
};

export const handler = createVercelHandler({
  env: process.env,
  fetchImpl: (url, init) => fetch(url, {
    method: init.method,
    headers: init.headers,
    body: init.body,
    ...(init.signal === undefined ? {} : { signal: init.signal }),
  }),
});

export default handler;
