export function isSidExpired(response: unknown): boolean {
  if (typeof response === 'string') return response.includes('session_key失效');
  if (typeof response !== 'object' || response === null) return false;

  const messages = [
    'msg' in response ? response.msg : undefined,
    'errmsg' in response ? response.errmsg : undefined,
    'error' in response ? response.error : undefined,
  ];
  return messages.some((message) => typeof message === 'string' && message.includes('session_key失效'));
}
