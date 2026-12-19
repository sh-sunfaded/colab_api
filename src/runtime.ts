import { createGoogleTokenProvider } from './auth.ts';
import type { FetchRequest, FetchResponse } from './auth.ts';
import type { Config } from './config.ts';
import { handleHttpRequest } from './entry.ts';
import type { HttpRequest, HttpResponse } from './entry.ts';
import { createGoogleClient } from './google.ts';
import type { GoogleFetchResponse } from './google.ts';

export type RuntimeFetch = (
  url: string,
  init: FetchRequest & { signal?: AbortSignal },
) => Promise<FetchResponse & GoogleFetchResponse>;

export type RuntimeOptions = {
  config: Config;
  fetchImpl: RuntimeFetch;
  now: () => number;
  randomUUID: () => string;
  audit: (line: string) => void;
};

export type Runtime = {
  handle: (request: HttpRequest) => Promise<HttpResponse>;
};

export const createRuntime = (options: RuntimeOptions): Runtime => {
  const getAccessToken = createGoogleTokenProvider({
    clientId: options.config.googleClientId,
    clientSecret: options.config.googleClientSecret,
    refreshToken: options.config.googleRefreshToken,
    fetchImpl: options.fetchImpl,
    now: options.now,
  });
  const upstream = createGoogleClient({
    url: options.config.googleMcpUrl,
    projectId: options.config.googleProjectId,
    getAccessToken,
    fetchImpl: options.fetchImpl,
    timeoutMs: options.config.googleTimeoutMs,
  });
  return {
    handle: (request: HttpRequest): Promise<HttpResponse> => handleHttpRequest(request, {
      config: options.config,
      upstream,
      now: options.now,
      randomUUID: options.randomUUID,
      audit: options.audit,
    }),
  };
};
