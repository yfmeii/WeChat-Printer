import type { ApiRequestOptions } from './contracts'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

export interface ApiError extends Error {
  code?: string
  status?: number
  details?: Record<string, unknown>
}

export function getApiError(error: unknown): ApiError {
  return error instanceof Error ? error : new Error(String(error))
}

export function request(path: string, options: ApiRequestOptions & { raw: true }): Promise<Response>
export function request<Result = unknown>(path: string, options?: ApiRequestOptions & { raw?: false }): Promise<Result>
export async function request(path: string, { method = 'GET', body, raw, key, signal }: ApiRequestOptions & { raw?: boolean } = {}): Promise<unknown> {
  let response: Response
  try {
    response = await fetch(path, {
      method, signal, cache: 'no-store', redirect: 'error',
      headers: {
        'X-Client': 'web-console',
        ...(key ? { Authorization: `Bearer ${key}` } : {}),
        ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}),
      },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    })
  } catch (error) {
    if (signal?.aborted) throw error
    throw new Error('无法连接打印服务，请确认服务已启动后重试。')
  }
  if (raw && response.ok) return response
  const payload: unknown = await response.json().catch(() => null)
  if (!response.ok || !payload) {
    const details = isRecord(payload) && isRecord(payload.error) ? payload.error : {}
    throw Object.assign(new Error(typeof details.message === 'string' && details.message || `服务响应异常（HTTP ${response.status}）。`), {
      code: typeof details.code === 'string' ? details.code : undefined, details, status: response.status,
    })
  }
  return payload
}
