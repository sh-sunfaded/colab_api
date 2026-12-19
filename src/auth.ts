import { createHash, timingSafeEqual } from 'node:crypto';

export type FetchRequest = {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal?: AbortSignal;
};

export type FetchResponse = {
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
};

export type FetchLike = (url: string, init: FetchRequest) => Promise<FetchResponse>;

export type GoogleTokenOptions = {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  fetchImpl: FetchLike;
  now: () => number;
};

const digest = (value: string): Buffer => createHash('sha256').update(value).digest();

export const isInboundAuthorized = (presented: string | undefined, expectedToken: string): boolean => {
  if (presented === undefined || expectedToken === '') {
    return false;
  }
  const match = /^Bearer ([^\s]+)$/.exec(presented);
  if (match === null) {
    return false;
  }
  const token = match[1];
  if (token === undefined) {
    return false;
  }
  return timingSafeEqual(digest(token), digest(expectedToken));
};

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

export const createGoogleTokenProvider = (options: GoogleTokenOptions): (() => Promise<string>) => {
  let cached: { token: string; expiresAt: number } | undefined;
  let pending: Promise<string> | undefined;

  const refresh = async (): Promise<string> => {
    const body = new URLSearchParams({
      client_id: options.clientId,
      client_secret: options.clientSecret,
      refresh_token: options.refreshToken,
      grant_type: 'refresh_token',
    }).toString();
    let response: FetchResponse;
    try {
      response = await options.fetchImpl('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body,
      });
    } catch {
      throw new Error('Google token refresh failed');
    }
    if (!response.ok) {
      throw new Error(`Google token refresh failed with status ${response.status}`);
    }
    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new Error('Invalid Google token response');
    }
    if (!isRecord(payload) || typeof payload.access_token !== 'string' || payload.access_token === '' || (
      typeof payload.expires_in !== 'number' || !Number.isFinite(payload.expires_in) || payload.expires_in <= 0
    )) {
      throw new Error('Invalid Google token response');
    }
    const token = payload.access_token;
    const lifetimeMs = Math.max(0, payload.expires_in * 1000 - 60_000);
    cached = { token, expiresAt: options.now() + lifetimeMs };
    return token;
  };

  return async (): Promise<string> => {
    if (cached !== undefined && options.now() < cached.expiresAt) {
      return cached.token;
    }
    if (pending !== undefined) {
      return pending;
    }
    const request = refresh();
    pending = request;
    try {
      return await request;
    } finally {
      if (pending === request) {
        pending = undefined;
      }
    }
  };
};
