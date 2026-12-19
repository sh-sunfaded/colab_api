export type AuditInput = {
  requestId: string;
  method: string;
  toolName: string;
  outcome: 'success' | 'error';
  durationMs: number;
  errorKind: string;
};

const fieldPattern = /^[A-Za-z0-9_.:/-]{1,128}$/;

const field = (value: string, name: string): string => {
  if (!fieldPattern.test(value)) {
    throw new Error(`Invalid audit field: ${name}`);
  }
  return value;
};

export const formatAuditLine = (input: AuditInput): string => {
  if (!Number.isFinite(input.durationMs) || input.durationMs < 0) {
    throw new Error('Invalid audit field: durationMs');
  }
  return [
    field(input.requestId, 'requestId'),
    field(input.method, 'method'),
    field(input.toolName, 'toolName'),
    field(input.outcome, 'outcome'),
    String(Math.floor(input.durationMs)),
    field(input.errorKind, 'errorKind'),
  ].join(' ');
};
