import https from 'node:https';
import { isSidExpired } from '../print-response.ts';
import type { PrinterPayload } from './print-payload.ts';

const WECHAT_PRINT_HOST = 'payapp.wechatpay.cn';
const WECHAT_PRINT_PATH = '/smartqr/printerad/printad';
const PRINT_TIMEOUT_MS = 20_000;

type PrinterErrorCode = 'sid_expired' | 'printer_rejected' | 'printer_unavailable';

export class PrinterError extends Error {
  readonly code: PrinterErrorCode;
  readonly details: Record<string, unknown>;

  constructor(code: PrinterErrorCode, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.code = code;
    this.details = details;
  }
}

interface PrinterRequest {
  hostname: string;
  path: string;
  body: string;
  timeoutMs: number;
}

interface PrinterResponse {
  statusCode: number;
  text: string;
}

interface WechatPrinterOptions {
  send?: (request: PrinterRequest) => PrinterResponse | Promise<PrinterResponse>;
}

function postJson({ hostname, path, body, timeoutMs }: PrinterRequest): Promise<PrinterResponse> {
  return new Promise((resolve, reject) => {
    const request = https.request({
      hostname,
      path,
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
    }, (response) => {
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, text: Buffer.concat(chunks).toString('utf8') }));
      response.on('error', reject);
    });
    request.on('error', reject);
    request.setTimeout(timeoutMs, () => request.destroy(new Error('打印服务响应超时')));
    request.end(body);
  });
}

/** Throws PrinterError for rejected or unavailable requests. Successful bodies are untyped. */
export function interpretPrinterResponse({ statusCode, text }: PrinterResponse): unknown {
  let responseBody: unknown = {};
  try { if (text) responseBody = JSON.parse(text); } catch { /* Non-JSON bodies are handled by status checks. */ }
  if (isSidExpired(responseBody) || isSidExpired(text)) {
    throw new PrinterError('sid_expired', '设备 SID 已失效，请更新设备凭据。');
  }

  if (typeof responseBody === 'object' && responseBody !== null && 'errcode' in responseBody
    && typeof responseBody.errcode === 'number' && responseBody.errcode !== 0) {
    const errcode = responseBody.errcode;
    const message = 'msg' in responseBody && typeof responseBody.msg === 'string' ? responseBody.msg : '';
    const errorMessage = 'errmsg' in responseBody && typeof responseBody.errmsg === 'string' ? responseBody.errmsg : '';
    throw new PrinterError('printer_rejected', message || errorMessage || `打印服务返回错误码 ${errcode}`, { printerErrcode: errcode });
  }
  if (statusCode < 200 || statusCode >= 300) {
    throw new PrinterError('printer_unavailable', `打印服务返回 HTTP ${statusCode}`, { printerStatus: statusCode });
  }
  return responseBody;
}

export function createWechatPrinter({ send = postJson }: WechatPrinterOptions = {}) {
  async function print(printerPayload: PrinterPayload): Promise<unknown> {
    let response: PrinterResponse;
    try {
      response = await send({
        hostname: WECHAT_PRINT_HOST,
        path: `${WECHAT_PRINT_PATH}?sid=${encodeURIComponent(printerPayload.sid)}`,
        body: JSON.stringify(printerPayload),
        timeoutMs: PRINT_TIMEOUT_MS,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '未知错误';
      throw new PrinterError('printer_unavailable', `无法连接打印服务：${message}`);
    }
    return interpretPrinterResponse(response);
  }
  return { print };
}
