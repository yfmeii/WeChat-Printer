import fs from 'node:fs';
import path from 'node:path';
import type { IncomingMessage, OutgoingHttpHeaders, RequestListener, ServerResponse } from 'node:http';
import { isRecord, KEY_ROLES, type Auth, type ApiKey, type Credentials, type Device, type LogEntry } from './domain.ts';
import { maskSecret, type Store } from './store.ts';
import { VerificationError, VERIFICATION_TTL_MS, type VerificationRegistry, type VerificationIntent } from './verification.ts';
import { PrinterError } from './wechat-printer.ts';
import { ImageUploadError, type fetchPublicImage, type ImageHost } from './image-host.ts';
import {
  PayloadError,
  rootFromRequestBody,
  buildPrinterPayload,
  verificationCodeRoot,
  summarizeRoot,
  type PrinterPayload,
} from './print-payload.ts';

export type LogLevel = 'INFO' | 'WARN' | 'ERROR';

interface RequestDependencies {
  store: Store;
  verifications: VerificationRegistry;
  printer: { print(payload: PrinterPayload): Promise<unknown> };
  imageHost: ImageHost;
  fetchPublicImage: typeof fetchPublicImage;
  staticRoot: string;
  log?: (level: LogLevel, message: string, detail?: string) => void;
  trustProxy?: boolean;
}

const JSON_BODY_LIMIT_BYTES = 1024 * 1024;
const IMAGE_BODY_LIMIT_BYTES = 12 * 1024 * 1024;
const MAX_NAME_LENGTH = 32;
const MAX_REFERENCE_LENGTH = 64;
const DEFAULT_ADMIN_KEY_NAME = '管理密钥';
export const CONSOLE_CLIENT_HEADER_VALUE = 'web-console';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

class ApiError extends Error {
  readonly statusCode: number;
  readonly code: string;
  readonly details: Record<string, unknown>;

  constructor(statusCode: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
  }
}

const VERIFICATION_ERROR_STATUS = {
  rate_limited: 429,
  verification_not_found: 410,
  too_many_attempts: 410,
  invalid_code: 422,
};

const PRINTER_ERROR_STATUS = {
  sid_expired: 409,
  printer_rejected: 502,
  printer_unavailable: 502,
};

function runVerificationAction<Result>(action: () => Result): Result {
  try {
    return action();
  } catch (error) {
    if (error instanceof VerificationError) throw new ApiError(VERIFICATION_ERROR_STATUS[error.code] || 400, error.code, error.message, error.details);
    throw error;
  }
}

function toSnakeCaseDetails(details: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(details).map(([key, value]) => [key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`), value]));
}

function sendJson(res: ServerResponse, statusCode: number, body: unknown, headers: OutgoingHttpHeaders = {}) {
  res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', ...headers });
  res.end(JSON.stringify(body));
}

function sendError(res: ServerResponse, error: ApiError) {
  const details = toSnakeCaseDetails(error.details || {});
  const headers = details.retry_after_seconds ? { 'Retry-After': String(details.retry_after_seconds) } : {};
  sendJson(res, error.statusCode, { error: { code: error.code, message: error.message, ...details } }, headers);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function readJsonBody(req: IncomingMessage, maxBytes: number): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let receivedBytes = 0;
    let rejected = false;
    req.on('data', (chunk: Buffer) => {
      if (rejected) return;
      receivedBytes += chunk.length;
      if (receivedBytes > maxBytes) {
        rejected = true;
        reject(new ApiError(413, 'payload_too_large', '请求体过大。'));
        req.resume();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (rejected) return;
      const text = Buffer.concat(chunks).toString('utf8');
      if (!text.trim()) { resolve({}); return; }
      let body: unknown;
      try { body = JSON.parse(text); } catch { reject(new ApiError(400, 'invalid_json', '请求体不是有效的 JSON。')); return; }
      if (!isRecord(body)) { reject(new ApiError(400, 'invalid_request', '请求体必须是 JSON 对象。')); return; }
      resolve(body);
    });
    req.on('error', reject);
  });
}

function optionalText(value: unknown, field: string): string {
  if (value == null) return '';
  if (typeof value !== 'string' && typeof value !== 'number') throw new ApiError(400, 'invalid_request', `${field} 格式无效。`);
  return String(value).trim();
}

function optionalName(value: unknown, fieldLabel: string) {
  const name = optionalText(value, fieldLabel);
  if (name.length > MAX_NAME_LENGTH) throw new ApiError(400, 'invalid_request', `${fieldLabel}最多 ${MAX_NAME_LENGTH} 个字符。`);
  return name;
}

function optionalDigits(value: unknown, fieldName: string) {
  const text = optionalText(value, fieldName);
  if (!text) return '';
  if (!/^\d{1,20}$/.test(text)) throw new ApiError(400, 'invalid_request', `${fieldName} 只能填写数字。`);
  return text;
}

function requiredText(value: unknown, fieldName: string, maxLength: number) {
  const text = typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';
  if (!text) throw new ApiError(400, 'invalid_request', `请填写 ${fieldName}。`);
  if (text.length > maxLength) throw new ApiError(400, 'invalid_request', `${fieldName} 过长。`);
  return text;
}

function parseCredentials(body: Record<string, unknown>, existingSn?: string): Credentials {
  const accountTypeText = requiredText(body.account_type, 'account_type', 10);
  if (!/^\d+$/.test(accountTypeText)) throw new ApiError(400, 'invalid_request', 'account_type 只能填写数字。');
  return {
    sn: existingSn || requiredText(body.sn, 'sn', 64),
    sid: requiredText(body.sid, 'sid', 512),
    accountType: Number(accountTypeText),
    accountId: optionalDigits(body.account_id, 'account_id'),
    subAccountId: optionalDigits(body.sub_account_id, 'sub_account_id'),
  };
}

function serializeDevice(device: Device, role: ApiKey['role']) {
  const basic = { id: device.id, name: device.name };
  if (role !== KEY_ROLES.admin) return basic;
  return {
    ...basic,
    sn: device.sn,
    sid_masked: maskSecret(device.sid),
    account_type: device.accountType,
    account_id: device.accountId || null,
    sub_account_id: device.subAccountId || null,
    created_at: device.createdAt,
    updated_at: device.updatedAt,
    verified_at: device.verifiedAt,
  };
}

function serializeKey(apiKey: ApiKey) {
  return {
    id: apiKey.id,
    name: apiKey.name,
    role: apiKey.role,
    prefix: apiKey.prefix,
    created_at: apiKey.createdAt,
    created_by_key_id: apiKey.createdByKeyId,
    last_used_at: apiKey.lastUsedAt,
    revoked_at: apiKey.revokedAt,
  };
}

function serializeLog(entry: LogEntry) {
  return {
    id: entry.id,
    time: entry.time,
    type: entry.type,
    event: entry.event,
    status: entry.status,
    channel: entry.channel || null,
    key_id: entry.keyId || null,
    key_name: entry.keyName || null,
    key_prefix: entry.keyPrefix || null,
    ip: entry.ip || null,
    reference: entry.reference || null,
    message: entry.message || '',
    error_code: entry.errorCode || null,
    summary: entry.summary || null,
  };
}

export function createRequestHandler({
  store,
  verifications,
  printer,
  imageHost,
  fetchPublicImage,
  staticRoot,
  log = (level, message, detail) => { if (level === 'ERROR') console.error(message, detail); },
  trustProxy = false,
}: RequestDependencies): RequestListener {
  function clientIp(req: IncomingMessage) {
    if (trustProxy) {
      const forwardedFor = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim();
      if (forwardedFor) return forwardedFor;
    }
    return (req.socket.remoteAddress || '').replace(/^::ffff:/, '');
  }

  function requestContext(req: IncomingMessage, auth?: Auth) {
    return {
      ip: clientIp(req),
      channel: req.headers['x-client'] === CONSOLE_CLIENT_HEADER_VALUE ? 'console' : 'api',
      keyId: auth?.apiKey.id || null,
      keyName: auth?.apiKey.name || null,
      keyPrefix: auth?.apiKey.prefix || null,
    } as const;
  }

  function appendAuditLog(entry: Parameters<Store['appendLog']>[0]) {
    try {
      return store.appendLog(entry);
    } catch (error) {
      log('ERROR', `审计日志写入失败（${entry.event}, ${entry.deviceId}）`, errorMessage(error));
      return null;
    }
  }

  function authenticateRequest(req: IncomingMessage): Auth {
    const authorization = String(req.headers.authorization || '');
    const bearerToken = authorization.match(/^Bearer\s+(\S+)$/i)?.[1];
    const plaintextKey = bearerToken || String(req.headers['x-api-key'] || '').trim();
    if (!plaintextKey) throw new ApiError(401, 'unauthorized', '缺少 API Key，请在 Authorization 头中以 Bearer 方式提供。');
    const auth = store.authenticate(plaintextKey);
    if (!auth) throw new ApiError(401, 'unauthorized', 'API Key 无效或已撤销。');
    return auth;
  }

  function requireAdmin(auth: Auth) {
    if (auth.apiKey.role !== KEY_ROLES.admin) throw new ApiError(403, 'forbidden', '此操作需要管理密钥。');
  }

  function getActiveKey(keyId: string, deviceId: string) {
    const apiKey = store.getKey(keyId);
    return apiKey?.deviceId === deviceId && !apiKey.revokedAt ? apiKey : null;
  }

  function requireActiveDevice(auth: Auth) {
    const device = store.getDevice(auth.device.id);
    if (!device || !getActiveKey(auth.apiKey.id, device.id)) throw new ApiError(401, 'unauthorized', 'API Key 无效或已撤销。');
    return device;
  }

  async function printVerificationCode(deviceName: string, intent: VerificationIntent) {
    const credentials = intent.payload.credentials;
    const issued = runVerificationAction(() => verifications.issue({ sn: credentials.sn, ...intent }));
    try {
      await printer.print(buildPrinterPayload(credentials, verificationCodeRoot(issued.code, deviceName)));
    } catch (error) {
      verifications.cancel(issued.verificationId);
      if (error instanceof PrinterError) {
        throw new ApiError(PRINTER_ERROR_STATUS[error.code] || 502, error.code, `验证码打印失败：${error.message}`, error.details);
      }
      throw error;
    }
    runVerificationAction(() => verifications.markPrinted(issued.verificationId));
    return { verification_id: issued.verificationId, expires_at: new Date(issued.expiresAt).toISOString(), expires_in_seconds: VERIFICATION_TTL_MS / 1000 };
  }

  async function registerDevice(req: IncomingMessage, res: ServerResponse) {
    const body = await readJsonBody(req, JSON_BODY_LIMIT_BYTES);
    const credentials = parseCredentials(body);
    const name = optionalName(body.name, '设备名称');
    const existingDevice = store.findDeviceBySn(credentials.sn);
    if (existingDevice && body.confirm_reset !== true) {
      throw new ApiError(409, 'key_reset_confirmation_required', '验证成功后，该设备的所有管理密钥和打印密钥都将失效。请确认后再打印验证码。', { existingDevice: true });
    }
    const deviceName = name || existingDevice?.name || `小票机 ${credentials.sn.slice(-4)}`;
    const result = await printVerificationCode(deviceName, {
      purpose: 'register',
      payload: { credentials, name, existingDeviceId: existingDevice?.id ?? null },
    });
    sendJson(res, 202, { ...result, existing_device: Boolean(existingDevice) });
  }

  async function confirmVerification(req: IncomingMessage, res: ServerResponse, verificationId: string) {
    const body = await readJsonBody(req, JSON_BODY_LIMIT_BYTES);
    const keyName = optionalName(body.key_name, '密钥名称') || DEFAULT_ADMIN_KEY_NAME;
    const verification = runVerificationAction(() => verifications.confirm(verificationId, body.code));
    const context = requestContext(req);

    if (verification.purpose === 'update_credentials') {
      const { deviceId, credentials, requestedBy } = verification.payload;
      if (getActiveKey(requestedBy.keyId, deviceId)?.role !== KEY_ROLES.admin) {
        throw new ApiError(410, 'verification_not_found', '验证码已失效，请重新发送。');
      }
      const device = store.saveDeviceCredentials({ deviceId, credentials });
      if (!device) throw new ApiError(410, 'verification_not_found', '验证码已失效，请重新发送。');
      appendAuditLog({
        type: 'device', event: 'credentials_updated', status: 'success', deviceId: device.id,
        ...context, keyId: requestedBy.keyId, keyName: requestedBy.keyName, keyPrefix: requestedBy.keyPrefix,
        message: '设备凭据已更新',
      });
      sendJson(res, 200, { device: serializeDevice(device, KEY_ROLES.admin) });
      return;
    }

    const { credentials, name, existingDeviceId } = verification.payload;
    const registration = store.registerVerifiedDevice({ credentials, name, keyName, existingDeviceId });
    if (!registration) throw new ApiError(410, 'verification_not_found', '验证码已失效，请重新发送。');
    const { device, created, apiKey, plaintextKey } = registration;
    verifications.invalidateForSn(device.sn);
    appendAuditLog({
      type: created ? 'device' : 'key', event: created ? 'device_registered' : 'keys_reset', status: 'success', deviceId: device.id,
      ...context, keyId: apiKey.id, keyName: apiKey.name, keyPrefix: apiKey.prefix,
      message: created ? '设备已添加，已创建管理密钥' : '已重设设备密钥，原有密钥已撤销',
    });
    sendJson(res, 201, {
      device: serializeDevice(device, KEY_ROLES.admin),
      api_key: { ...serializeKey(apiKey), key: plaintextKey },
      created_device: created,
    });
  }

  function getMe(res: ServerResponse, auth: Auth) {
    sendJson(res, 200, { device: serializeDevice(auth.device, auth.apiKey.role), api_key: serializeKey(auth.apiKey) });
  }

  async function updateDevice(req: IncomingMessage, res: ServerResponse, auth: Auth) {
    requireAdmin(auth);
    const body = await readJsonBody(req, JSON_BODY_LIMIT_BYTES);
    requireActiveDevice(auth);
    const name = optionalName(body.name, '设备名称');
    if (!name) throw new ApiError(400, 'invalid_request', '请填写设备名称。');
    const device = store.renameDevice(auth.device.id, name);
    if (!device) throw new ApiError(404, 'not_found', '设备不存在。');
    appendAuditLog({ type: 'device', event: 'device_renamed', status: 'success', deviceId: device.id, ...requestContext(req, auth), message: `设备名称改为「${name}」` });
    sendJson(res, 200, { device: serializeDevice(device, KEY_ROLES.admin) });
  }

  async function requestCredentialUpdate(req: IncomingMessage, res: ServerResponse, auth: Auth) {
    requireAdmin(auth);
    const body = await readJsonBody(req, JSON_BODY_LIMIT_BYTES);
    const device = requireActiveDevice(auth);
    const credentials = parseCredentials(body, device.sn);
    const result = await printVerificationCode(device.name, {
      purpose: 'update_credentials',
      payload: {
        deviceId: device.id,
        credentials,
        requestedBy: { keyId: auth.apiKey.id, keyName: auth.apiKey.name, keyPrefix: auth.apiKey.prefix },
      },
    });
    sendJson(res, 202, result);
  }

  async function printReceipt(req: IncomingMessage, res: ServerResponse, auth: Auth) {
    const body = await readJsonBody(req, JSON_BODY_LIMIT_BYTES);
    const device = requireActiveDevice(auth);
    const context = requestContext(req, auth);
    const reference = optionalText(body.reference, 'reference');
    if (reference.length > MAX_REFERENCE_LENGTH) throw new ApiError(400, 'invalid_request', `reference 最多 ${MAX_REFERENCE_LENGTH} 个字符。`);
    let root;
    try {
      root = rootFromRequestBody(body);
    } catch (error) {
      if (error instanceof PayloadError) throw new ApiError(400, error.code, error.message);
      throw error;
    }
    const summary = summarizeRoot(root);
    try {
      await printer.print(buildPrinterPayload(device, root));
    } catch (error) {
      if (!(error instanceof PrinterError)) throw error;
      const logEntry = appendAuditLog({
        type: 'print', event: 'print', status: 'failed', deviceId: auth.device.id, ...context,
        reference, summary, root, errorCode: error.code, message: error.message,
      });
      throw new ApiError(PRINTER_ERROR_STATUS[error.code] || 502, error.code, error.message, { ...error.details, ...(logEntry && { logId: logEntry.id }) });
    }
    const logEntry = appendAuditLog({
      type: 'print', event: 'print', status: 'success', deviceId: auth.device.id, ...context,
      reference, summary, root, message: '已发送到小票机',
    });
    sendJson(res, 200, { ...(logEntry && { id: logEntry.id }), status: 'printed', device_id: auth.device.id, reference: reference || null });
  }

  function listLogs(res: ServerResponse, auth: Auth, searchParams: URLSearchParams) {
    const requestedLimit = Number(searchParams.get('limit') || 50);
    const limit = Number.isInteger(requestedLimit) ? Math.min(100, Math.max(1, requestedLimit)) : 50;
    const isAdmin = auth.apiKey.role === KEY_ROLES.admin;
    const requestedKeyId = searchParams.get('key_id') || null;
    const requestedType = searchParams.get('type');
    const type = requestedType === 'print' || requestedType === 'device' || requestedType === 'key' ? requestedType : null;
    const { entries, nextBeforeLogId } = store.queryLogs({
      deviceId: auth.device.id,
      keyId: isAdmin ? requestedKeyId : auth.apiKey.id,
      type,
      logId: searchParams.get('log_id'),
      limit,
      beforeLogId: searchParams.get('before') || null,
    });
    sendJson(res, 200, { data: entries.map(serializeLog), next_before: nextBeforeLogId });
  }

  function getLog(res: ServerResponse, auth: Auth, logId: string) {
    const isAdmin = auth.apiKey.role === KEY_ROLES.admin;
    const [entry] = store.queryLogs({ deviceId: auth.device.id, keyId: isAdmin ? null : auth.apiKey.id, logId, limit: 1 }).entries;
    if (!entry) throw new ApiError(404, 'not_found', '日志不存在。');
    sendJson(res, 200, { data: { ...serializeLog(entry), root: entry.root ?? null } });
  }

  function listKeys(res: ServerResponse, auth: Auth) {
    requireAdmin(auth);
    const keys = store.listKeys(auth.device.id).map(serializeKey).reverse();
    sendJson(res, 200, { data: keys });
  }

  async function createPrintKey(req: IncomingMessage, res: ServerResponse, auth: Auth) {
    requireAdmin(auth);
    const body = await readJsonBody(req, JSON_BODY_LIMIT_BYTES);
    requireActiveDevice(auth);
    const name = optionalName(body.name, '密钥名称');
    if (!name) throw new ApiError(400, 'invalid_request', '请填写密钥名称，用于在日志中区分来源。');
    const { apiKey, plaintextKey } = store.createApiKey({ deviceId: auth.device.id, name, role: KEY_ROLES.print, createdByKeyId: auth.apiKey.id });
    appendAuditLog({
      type: 'key', event: 'key_created', status: 'success', deviceId: auth.device.id, ...requestContext(req, auth),
      message: `创建打印密钥「${name}」（${apiKey.prefix}…）`,
    });
    sendJson(res, 201, { api_key: { ...serializeKey(apiKey), key: plaintextKey } });
  }

  function revokeKey(req: IncomingMessage, res: ServerResponse, auth: Auth, keyId: string) {
    requireAdmin(auth);
    const apiKey = store.revokeKey(auth.device.id, keyId);
    if (!apiKey) throw new ApiError(404, 'not_found', '密钥不存在。');
    appendAuditLog({
      type: 'key', event: 'key_revoked', status: 'success', deviceId: auth.device.id, ...requestContext(req, auth),
      message: `撤销密钥「${apiKey.name}」（${apiKey.prefix}…）`,
    });
    sendJson(res, 200, { api_key: serializeKey(apiKey) });
  }

  async function uploadEditorImage(req: IncomingMessage, res: ServerResponse, auth: Auth) {
    const body = await readJsonBody(req, IMAGE_BODY_LIMIT_BYTES);
    requireActiveDevice(auth);
    if (typeof body.data_url !== 'string') throw new ApiError(400, 'invalid_request', '请提供图片数据。');
    let uploaded;
    try {
      uploaded = await imageHost.upload(body.data_url);
    } catch (error) {
      if (error instanceof ImageUploadError) {
        const status = { invalid_image: 400, image_too_large: 413, image_host_unavailable: 503 }[error.code];
        throw new ApiError(status, error.code, error.message);
      }
      log('ERROR', '图片上传失败', errorMessage(error));
      throw new ApiError(500, 'image_upload_failed', '无法保存图片，请稍后重试。');
    }
    sendJson(res, 200, { url: uploaded.url, expires_at: new Date(uploaded.expiresAt).toISOString() });
  }

  async function proxyEditorImage(res: ServerResponse, searchParams: URLSearchParams) {
    const imageUrl = searchParams.get('url') ?? '';
    const hostedFileName = imageHost.hostedFileNameFromUrl(imageUrl);
    if (hostedFileName) {
      const hostedImage = await imageHost.readHostedImage(hostedFileName);
      if (!hostedImage) throw new ApiError(410, 'image_expired', '图片已过期。');
      res.writeHead(200, {
        'Content-Type': hostedImage.contentType,
        'Cache-Control': 'no-store',
        'X-Image-Expires-At': new Date(hostedImage.expiresAt).toISOString(),
      });
      res.end(hostedImage.body);
      return;
    }
    try {
      const image = await fetchPublicImage(imageUrl);
      res.writeHead(200, { 'Content-Type': image.contentType, 'Cache-Control': 'private, max-age=300' });
      res.end(image.body);
    } catch (error) {
      throw new ApiError(502, 'image_fetch_failed', errorMessage(error));
    }
  }

  async function serveHostedImage(req: IncomingMessage, res: ServerResponse, fileName: string) {
    const hostedImage = req.method === 'GET' || req.method === 'HEAD' ? await imageHost.readHostedImage(fileName) : null;
    if (!hostedImage) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end('Not found');
      return;
    }
    res.writeHead(200, {
      'Content-Type': hostedImage.contentType,
      'Content-Length': hostedImage.body.length,
      'Cache-Control': 'no-store',
    });
    res.end(req.method === 'HEAD' ? undefined : hostedImage.body);
  }

  async function routeApi(req: IncomingMessage, res: ServerResponse, requestUrl: URL) {
    const { pathname, searchParams } = requestUrl;
    const method = req.method;

    if (method === 'POST' && pathname === '/v1/devices') return registerDevice(req, res);
    const confirmMatch = pathname.match(/^\/v1\/verifications\/([A-Za-z0-9_]+)\/confirm$/);
    if (method === 'POST' && confirmMatch) return confirmVerification(req, res, confirmMatch[1]);

    const auth = authenticateRequest(req);
    if (method === 'GET' && pathname === '/v1/me') return getMe(res, auth);
    if (method === 'PATCH' && pathname === '/v1/device') return updateDevice(req, res, auth);
    if (method === 'POST' && pathname === '/v1/device/verifications') return requestCredentialUpdate(req, res, auth);
    if (method === 'POST' && pathname === '/v1/print') return printReceipt(req, res, auth);
    if (method === 'GET' && pathname === '/v1/logs') return listLogs(res, auth, searchParams);
    const logMatch = pathname.match(/^\/v1\/logs\/([A-Za-z0-9_]+)$/);
    if (method === 'GET' && logMatch) return getLog(res, auth, logMatch[1]);
    if (method === 'GET' && pathname === '/v1/keys') return listKeys(res, auth);
    if (method === 'POST' && pathname === '/v1/keys') return createPrintKey(req, res, auth);
    const keyMatch = pathname.match(/^\/v1\/keys\/([A-Za-z0-9_]+)$/);
    if (method === 'DELETE' && keyMatch) return revokeKey(req, res, auth, keyMatch[1]);
    if (method === 'POST' && pathname === '/v1/images') return uploadEditorImage(req, res, auth);
    if (method === 'GET' && pathname === '/v1/image-proxy') return proxyEditorImage(res, searchParams);
    throw new ApiError(404, 'not_found', '接口不存在。');
  }

  function serveStatic(req: IncomingMessage, res: ServerResponse, requestUrl: URL) {
    const pathname = requestUrl.pathname;
    const fileName = pathname === '/' || pathname === '/index.html' ? 'index.html'
      : /^\/assets\/[\w.-]+\.(?:js|css)$/.test(pathname) ? pathname.slice(1) : null;
    if (!fileName || (req.method !== 'GET' && req.method !== 'HEAD')) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Not found');
      return;
    }
    fs.readFile(path.join(staticRoot, fileName), (error, contents) => {
      if (error) {
        const missing = error.code === 'ENOENT';
        res.writeHead(missing && fileName === 'index.html' ? 503 : missing ? 404 : 500, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end(missing && fileName === 'index.html' ? '请先运行 npm ci 和 npm run build，再刷新页面。' : missing ? 'Not found' : 'Server error');
        return;
      }
      res.writeHead(200, { 'Content-Type': MIME_TYPES[path.extname(fileName)], 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : contents);
    });
  }

  return function handleRequest(req, res) {
    const requestUrl = URL.parse(req.url ?? '/', 'http://localhost');
    if (!requestUrl) {
      sendError(res, new ApiError(400, 'invalid_request', '请求地址无效。'));
      return;
    }
    const startedAt = Date.now();
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('X-Frame-Options', 'DENY');
    res.on('finish', () => {
      const level = res.statusCode >= 500 ? 'ERROR' : res.statusCode >= 400 ? 'WARN' : 'INFO';
      log(level, `HTTP ${req.method} ${requestUrl.pathname} -> ${res.statusCode}`, `${Date.now() - startedAt} ms`);
    });
    if (!requestUrl.pathname.startsWith('/v1/')) {
      const hostedImageMatch = requestUrl.pathname.match(/^\/images\/([^/]+)$/);
      if (hostedImageMatch) {
        serveHostedImage(req, res, hostedImageMatch[1]).catch((error: unknown) => {
          log('ERROR', '图片读取失败', errorMessage(error));
          if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
          res.end('Server error');
        });
        return;
      }
      serveStatic(req, res, requestUrl);
      return;
    }
    routeApi(req, res, requestUrl).catch((error: unknown) => {
      if (error instanceof ApiError) {
        sendError(res, error);
        return;
      }
      log('ERROR', '接口处理失败', error instanceof Error ? error.stack || error.message : errorMessage(error));
      sendError(res, new ApiError(500, 'internal_error', '服务内部错误。'));
    });
  };
}
