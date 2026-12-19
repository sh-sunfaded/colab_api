import type { JsonRpcId } from './jsonrpc.ts';

export type GoogleFetchRequest = {
  method: string;
  headers: Record<string, string>;
  body: string;
  signal: AbortSignal;
};

export type GoogleFetchResponse = {
  ok: boolean;
  status: number;
  text: () => Promise<string>;
};

export type GoogleFetchLike = (url: string, init: GoogleFetchRequest) => Promise<GoogleFetchResponse>;

export type GoogleClientOptions = {
  url: string;
  projectId: string;
  getAccessToken: () => Promise<string>;
  fetchImpl: GoogleFetchLike;
  timeoutMs: number;
};

export type GoogleClient = {
  send: (body: string, expectedId?: JsonRpcId) => Promise<unknown>;
};

const invalidResponse = (): Error => new Error('Invalid Google MCP response');

const isRecord = (value: unknown): value is Record<string, unknown> => (
  typeof value === 'object' && value !== null && !Array.isArray(value)
);

const isTerminalMessage = (value: unknown): value is Record<string, unknown> => (
  isRecord(value) && ('result' in value || 'error' in value)
);

const parseJson = (text: string): unknown => {
  try {
    return JSON.parse(text);
  } catch {
    throw invalidResponse();
  }
};

const parseSseMessages = (text: string): unknown[] => {
  const events: string[] = [];
  let dataLines: string[] = [];
  const flush = (): void => {
    if (dataLines.length > 0) {
      events.push(dataLines.join('\n'));
      dataLines = [];
    }
  };
  for (const line of text.split(/\r?\n/)) {
    if (line === '') {
      flush();
    } else if (line.startsWith('data:')) {
      const value = line.slice(5);
      dataLines.push(value.startsWith(' ') ? value.slice(1) : value);
    }
  }
  flush();
  if (events.length === 0) {
    throw invalidResponse();
  }
  return events.map((event) => parseJson(event));
};

const selectMessage = (messages: unknown[], expectedId: JsonRpcId | undefined): unknown => {
  if (expectedId === undefined) {
    if (messages.length !== 1 || !isTerminalMessage(messages[0])) {
      throw invalidResponse();
    }
    return messages[0];
  }
  const matching = messages.filter((message) => isTerminalMessage(message) && message.id === expectedId);
  const unrelated = messages.filter((message) => isTerminalMessage(message) && message.id !== expectedId);
  if (matching.length !== 1 || unrelated.length > 0) {
    throw invalidResponse();
  }
  return matching[0];
};

export const normalizeGoogleResponse = (text: string, expectedId?: JsonRpcId): unknown => {
  const trimmed = text.trim();
  if (trimmed === '') {
    throw invalidResponse();
  }
  if (trimmed.startsWith('data:') || trimmed.startsWith('event:') || trimmed.startsWith(':')) {
    return selectMessage(parseSseMessages(text), expectedId);
  }
  return selectMessage([parseJson(trimmed)], expectedId);
};

export const createGoogleClient = (options: GoogleClientOptions): GoogleClient => {
  if (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0) {
    throw new Error('Invalid Google MCP timeout');
  }
  return {
    send: async (body: string, expectedId?: JsonRpcId): Promise<unknown> => {
      const accessToken = await options.getAccessToken();
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort();
      }, options.timeoutMs);
      try {
        let response: GoogleFetchResponse;
        try {
          response = await options.fetchImpl(options.url, {
            method: 'POST',
            headers: {
              authorization: `Bearer ${accessToken}`,
              'x-goog-user-project': options.projectId,
              'content-type': 'application/json',
              accept: 'application/json, text/event-stream',
            },
            body,
            signal: controller.signal,
          });
        } catch {
          if (timedOut) {
            throw new Error('Google MCP request timed out');
          }
          throw new Error('Google MCP request failed');
        }
        if (timedOut) {
          throw new Error('Google MCP request timed out');
        }
        if (!response.ok) {
          throw new Error(`Google MCP request failed with status ${response.status}`);
        }
        let text: string;
        try {
          text = await response.text();
        } catch {
          if (timedOut) {
            throw new Error('Google MCP request timed out');
          }
          throw new Error('Google MCP response read failed');
        }
        if (timedOut) {
          throw new Error('Google MCP request timed out');
        }
        return normalizeGoogleResponse(text, expectedId);
      } finally {
        clearTimeout(timer);
      }
    },
  };
};
