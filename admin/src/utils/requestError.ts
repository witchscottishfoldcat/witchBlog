function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' ? value as Record<string, unknown> : {};
}

function describe(value: unknown): string {
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) return value.map(describe).filter(Boolean).join('；');
  const { loc, msg, message } = record(value);
  const text = msg ?? message;
  if (typeof text === 'string') {
    return Array.isArray(loc) && loc.length ? loc.join('.') + ': ' + text : text;
  }
  return value && typeof value === 'object' ? JSON.stringify(value) : '';
}

// 兼容生成的 API 客户端、Axios 及普通 Error。
export function requestError(value: unknown) {
  const error = record(value);
  const response = record(error.response);
  const status = response.status ?? error.status;
  const body = response.data ?? error.body;
  const detail = describe(record(body).detail ?? body);
  const message = typeof error.message === 'string' ? error.message : typeof value === 'string' ? value : '';
  return {
    status: typeof status === 'number' ? status : undefined,
    code: error.code,
    request: record(error.request),
    detail,
    message: detail || message,
  };
}
