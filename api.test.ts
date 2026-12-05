import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { test, after } from 'node:test';
import { DATABASE_FILENAME } from './server/database.ts';
import { createStore } from './server/store.ts';
import { createVerificationRegistry } from './server/verification.ts';
import { PrinterError } from './server/wechat-printer.ts';
import { createRequestHandler } from './server/app.ts';
import { createImageHost } from './server/image-host.ts';
import type { PrinterPayload } from './server/print-payload.ts';

type RequestOptions = { body?: object; apiKey?: string; headers?: Record<string, string> };
type VerificationResponse = { verification_id: string };
type RegistrationResponse = VerificationResponse & { existing_device: boolean };
type CreatedKeyResponse = { api_key: { id: string; key: string; role: string } };
type DeviceResponse = { device: { id: string } };
type ConfirmedRegistrationResponse = CreatedKeyResponse & {
  created_device: boolean;
  device: { id: string; name: string; sid_masked: string; account_id: string };
};
type ErrorResponse<Details = object> = { error: { code: string } & Details };
type ListResponse<Entry> = { data: Entry[] };
type LogsResponse = ListResponse<{ id: string }> & { next_before: string | null };

const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-printer-test-'));
const staticDirectory = path.join(dataDirectory, 'dist');
fs.mkdirSync(path.join(staticDirectory, 'assets'), { recursive: true });
fs.writeFileSync(path.join(staticDirectory, 'index.html'), '<div id="root"></div>');
fs.writeFileSync(path.join(staticDirectory, 'assets', 'index-test.js'), 'export {}');
const printedPayloads: PrinterPayload[] = [];
const auditErrors: { message: string; detail?: string }[] = [];
let nextPrinterFailure: PrinterError | null = null;
let nextPrinterWait: (() => Promise<void>) | null = null;

const fakePrinter = {
  async print(payload: PrinterPayload) {
    if (nextPrinterFailure) {
      const failure = nextPrinterFailure;
      nextPrinterFailure = null;
      throw failure;
    }
    printedPayloads.push(payload);
    if (nextPrinterWait) {
      const waitForPrinter = nextPrinterWait;
      nextPrinterWait = null;
      await waitForPrinter();
    }
    return { errcode: 0 };
  },
};

const store = createStore({ dataDirectory });
const IMAGE_TTL_MS = 60 * 60 * 1000;
let imageHostTime = Date.now();
const imageHost = createImageHost({
  publicBaseUrl: 'https://print.example.com/',
  storageDirectory: path.join(dataDirectory, 'images'),
  now: () => imageHostTime,
});
const handler = createRequestHandler({
  store,
  verifications: createVerificationRegistry({ cooldownMs: 0 }),
  printer: fakePrinter,
  imageHost,
  fetchPublicImage: async () => ({ contentType: 'image/png', body: Buffer.from('png') }),
  staticRoot: staticDirectory,
  log: (level, message, detail) => {
    if (level === 'ERROR') auditErrors.push({ message, detail });
  },
});
const server = http.createServer(handler);
const serverReady = new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));

after(async () => {
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  imageHost.close();
  store.close();
  fs.rmSync(dataDirectory, { recursive: true, force: true });
});

function serverPort() {
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  return address.port;
}

async function request<Json = unknown>(method: string, pathname: string, { body, apiKey, headers = {} }: RequestOptions = {}) {
  await serverReady;
  const response = await fetch(`http://127.0.0.1:${serverPort()}${pathname}`, {
    method,
    headers: {
      ...(body ? { 'Content-Type': 'application/json' } : {}),
      ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await response.text();
  let json: unknown = null;
  try { json = JSON.parse(text); } catch { /* static responses are not JSON */ }
  return { status: response.status, json: json as Json, text };
}

function lastPrintedPayload() {
  const payload = printedPayloads.at(-1);
  assert.ok(payload);
  return payload;
}

function lastPrintedCode() {
  const root = lastPrintedPayload().ad_content.user_define_template.root;
  const codeNode = root.find((node) => 'content' in node && node.content);
  assert.ok(codeNode && 'content' in codeNode);
  const code = codeNode.content?.lines?.linelist?.[0]?.column?.[0];
  assert.ok(typeof code === 'string');
  return code.replace(/\s/g, '');
}

const deviceCredentials = {
  name: '前台',
  sn: 'TEST-SN-0001',
  sid: 'sid-original-value',
  account_type: 4,
  account_id: '716206120',
  sub_account_id: '29206424',
};

let adminKey: string;
let printKey: string;
let printKeyId: string;
let deviceId: string;

test('registering a device prints a code and confirming it issues an admin key', async () => {
  const registration = await request<RegistrationResponse>('POST', '/v1/devices', { body: deviceCredentials });
  assert.strictEqual(registration.status, 202);
  assert.match(registration.json.verification_id, /^ver_/);
  assert.strictEqual(registration.json.existing_device, false);
  const codePayload = lastPrintedPayload();
  assert.strictEqual(codePayload.device_sn, 'TEST-SN-0001');
  assert.strictEqual(codePayload.account_id, 716206120);
  assert.strictEqual(codePayload.sub_account_id, 29206424);

  const wrongCode = lastPrintedCode() === '000000' ? '111111' : '000000';
  const rejected = await request<ErrorResponse<{ attempts_remaining: number }>>('POST', `/v1/verifications/${registration.json.verification_id}/confirm`, { body: { code: wrongCode } });
  assert.strictEqual(rejected.status, 422);
  assert.strictEqual(rejected.json.error.code, 'invalid_code');
  assert.strictEqual(rejected.json.error.attempts_remaining, 4);

  const confirmed = await request<ConfirmedRegistrationResponse>('POST', `/v1/verifications/${registration.json.verification_id}/confirm`, { body: { code: lastPrintedCode() } });
  assert.strictEqual(confirmed.status, 201);
  assert.match(confirmed.json.api_key.key, /^wcp_/);
  assert.strictEqual(confirmed.json.api_key.role, 'admin');
  assert.match(confirmed.json.device.id, /^dev_/);
  assert.strictEqual(confirmed.json.device.sid_masked.includes('original'), false);
  adminKey = confirmed.json.api_key.key;
  deviceId = confirmed.json.device.id;

  const reused = await request('POST', `/v1/verifications/${registration.json.verification_id}/confirm`, { body: { code: lastPrintedCode() } });
  assert.strictEqual(reused.status, 410);
});

test('the database does not store plaintext API keys and the API masks SIDs', async () => {
  const storeContents = fs.readFileSync(path.join(dataDirectory, DATABASE_FILENAME));
  assert.strictEqual(storeContents.includes(adminKey), false);
  const me = await request<DeviceResponse>('GET', '/v1/me', { apiKey: adminKey });
  assert.strictEqual(me.status, 200);
  assert.strictEqual(JSON.stringify(me.json).includes('sid-original-value'), false);
  assert.strictEqual(me.json.device.id, deviceId);
});

test('admin keys create print keys bound to the same device', async () => {
  const created = await request<CreatedKeyResponse>('POST', '/v1/keys', { apiKey: adminKey, body: { name: '收银系统' } });
  assert.strictEqual(created.status, 201);
  assert.strictEqual(created.json.api_key.role, 'print');
  printKey = created.json.api_key.key;
  printKeyId = created.json.api_key.id;

  const me = await request<DeviceResponse>('GET', '/v1/me', { apiKey: printKey });
  assert.deepStrictEqual(Object.keys(me.json.device).sort(), ['id', 'name']);
  assert.strictEqual(me.json.device.id, deviceId);

  const forbidden = await request('POST', '/v1/keys', { apiKey: printKey, body: { name: 'x' } });
  assert.strictEqual(forbidden.status, 403);
  const forbiddenList = await request('GET', '/v1/keys', { apiKey: printKey });
  assert.strictEqual(forbiddenList.status, 403);
});

test('printing uses stored credentials and records the source key', async () => {
  const printed = await request<{ status: string }>('POST', '/v1/print', { apiKey: printKey, body: { text: '订单 #1001\n合计 ¥12.00', reference: 'order-1001' } });
  assert.strictEqual(printed.status, 200);
  assert.strictEqual(printed.json.status, 'printed');
  const payload = lastPrintedPayload();
  assert.strictEqual(payload.sid, 'sid-original-value');
  assert.strictEqual(payload.account_type, 4);
  const firstNode = payload.ad_content.user_define_template.root[0];
  assert.ok(firstNode && 'text' in firstNode);
  assert.strictEqual(firstNode.text?.column?.[0]?.value, '订单 #1001\n合计 ¥12.00');

  const consolePrint = await request('POST', '/v1/print', {
    apiKey: adminKey,
    headers: { 'X-Client': 'web-console' },
    body: { ad_content: { user_define_template: { root: [{ text: { column: [{ value: '控制台' }], column_align: [{}] } }] } } },
  });
  assert.strictEqual(consolePrint.status, 200);

  const adminLogs = await request<ListResponse<{ channel: string; key_name?: string; reference?: string }>>('GET', '/v1/logs?type=print', { apiKey: adminKey });
  assert.strictEqual(adminLogs.json.data.length, 2);
  assert.strictEqual(adminLogs.json.data[0]?.channel, 'console');
  assert.strictEqual(adminLogs.json.data[1]?.key_name, '收银系统');
  assert.strictEqual(adminLogs.json.data[1]?.reference, 'order-1001');
  assert.strictEqual(adminLogs.json.data[1]?.channel, 'api');

  const printKeyLogs = await request<ListResponse<{ key_id: string }>>('GET', '/v1/logs', { apiKey: printKey });
  assert.ok(printKeyLogs.json.data.every((entry) => entry.key_id === printKeyId));
});

test('an exact log ID composes with filters and stays within the key and device scope', async () => {
  const printed = await request<{ id: string }>('POST', '/v1/print', { apiKey: printKey, body: { text: '按编号查询' } });
  const laterPrint = await request<{ id: string }>('POST', '/v1/print', { apiKey: adminKey, body: { text: '管理员打印' } });
  assert.strictEqual(printed.status, 200);
  assert.strictEqual(laterPrint.status, 200);
  const logId = printed.json.id;
  const otherLogId = laterPrint.json.id;
  assert.match(logId, /^log_/);
  assert.match(otherLogId, /^log_/);

  const otherRegistration = await request<VerificationResponse>('POST', '/v1/devices', { body: { ...deviceCredentials, sn: 'TEST-SN-LOG-SCOPE' } });
  assert.strictEqual(otherRegistration.status, 202);
  const otherDevice = await request<CreatedKeyResponse>('POST', `/v1/verifications/${otherRegistration.json.verification_id}/confirm`, { body: { code: lastPrintedCode() } });
  assert.strictEqual(otherDevice.status, 201);

  async function expectLogs(apiKey: string, filters: Record<string, string>, expectedIds: string[]) {
    const result = await request<LogsResponse>('GET', `/v1/logs?${new URLSearchParams(filters)}`, { apiKey });
    assert.strictEqual(result.status, 200);
    assert.deepStrictEqual(result.json.data.map((entry) => entry.id), expectedIds);
    assert.strictEqual(result.json.next_before, null);
  }

  await expectLogs(adminKey, { log_id: logId, type: 'print', key_id: printKeyId, limit: '1', before: otherLogId }, [logId]);
  await expectLogs(printKey, { log_id: logId }, [logId]);
  await expectLogs(adminKey, { log_id: logId.slice(0, -1) }, []);
  await expectLogs(adminKey, { log_id: '' }, []);
  await expectLogs(adminKey, { log_id: logId, type: 'device' }, []);
  await expectLogs(adminKey, { log_id: otherLogId, key_id: printKeyId }, []);
  await expectLogs(adminKey, { log_id: logId, before: logId }, []);
  await expectLogs(printKey, { log_id: otherLogId }, []);
  await expectLogs(otherDevice.json.api_key.key, { log_id: logId }, []);

  type LogDetailResponse = { data: { id: string; summary: { firstLine: string }; root: unknown[] | null } };
  const detail = await request<LogDetailResponse>('GET', `/v1/logs/${logId}`, { apiKey: printKey });
  assert.strictEqual(detail.status, 200);
  assert.strictEqual(detail.json.data.id, logId);
  assert.strictEqual(detail.json.data.summary.firstLine, '按编号查询');
  assert.deepStrictEqual(detail.json.data.root, [{ text: { column: [{ value: '按编号查询' }], column_align: [{}] } }]);
  assert.strictEqual((await request('GET', `/v1/logs/${logId}`, { apiKey: adminKey })).status, 200);
  assert.strictEqual((await request('GET', `/v1/logs/${otherLogId}`, { apiKey: printKey })).status, 404);
  assert.strictEqual((await request('GET', `/v1/logs/${logId}`, { apiKey: otherDevice.json.api_key.key })).status, 404);
  const listed = await request<ListResponse<Record<string, unknown>>>('GET', `/v1/logs?${new URLSearchParams({ log_id: logId })}`, { apiKey: adminKey });
  assert.ok(listed.json.data[0] && !('root' in listed.json.data[0]));
});

test('invalid print payloads and printer failures return actionable errors', async () => {
  const empty = await request<ErrorResponse>('POST', '/v1/print', { apiKey: printKey, body: {} });
  assert.strictEqual(empty.status, 400);
  assert.strictEqual(empty.json.error.code, 'invalid_request');

  const badNode = await request('POST', '/v1/print', { apiKey: printKey, body: { ad_content: { user_define_template: { root: [{ script: 1 }] } } } });
  assert.strictEqual(badNode.status, 400);

  nextPrinterFailure = new PrinterError('sid_expired', '设备 SID 已失效，请更新设备凭据。');
  const expired = await request<ErrorResponse<{ log_id: string }>>('POST', '/v1/print', { apiKey: printKey, body: { text: 'hello' } });
  assert.strictEqual(expired.status, 409);
  assert.strictEqual(expired.json.error.code, 'sid_expired');
  assert.match(expired.json.error.log_id, /^log_/);
  const failedLog = await request<ListResponse<{ id: string; status: string }>>('GET', `/v1/logs?${new URLSearchParams({ log_id: expired.json.error.log_id })}`, { apiKey: printKey });
  assert.strictEqual(failedLog.status, 200);
  assert.deepStrictEqual(failedLog.json.data.map(({ id, status }) => ({ id, status })), [{ id: expired.json.error.log_id, status: 'failed' }]);

  const unauthorized = await request('POST', '/v1/print', { apiKey: 'wcp_invalid', body: { text: 'hello' } });
  assert.strictEqual(unauthorized.status, 401);
});

test('a failed code print releases the cooldown and reports the printer error', async () => {
  nextPrinterFailure = new PrinterError('printer_rejected', '只有商家通用户才可以操作设备', { printerErrcode: 268697610 });
  const failed = await request<ErrorResponse<{ printer_errcode: number }>>('POST', '/v1/devices', { body: { ...deviceCredentials, sn: 'TEST-SN-0002' } });
  assert.strictEqual(failed.status, 502);
  assert.strictEqual(failed.json.error.printer_errcode, 268697610);
});

test('audit append failures preserve print results and saved credential and key changes', async (context) => {
  const updatedSid = 'sid-audit-failure-update';
  const credentialUpdate = await request<VerificationResponse>('POST', '/v1/device/verifications', {
    apiKey: adminKey,
    body: { ...deviceCredentials, sid: updatedSid },
  });
  assert.strictEqual(credentialUpdate.status, 202);
  const verificationCode = lastPrintedCode();
  const logsBefore = await request<LogsResponse>('GET', '/v1/logs', { apiKey: adminKey });
  assert.strictEqual(logsBefore.status, 200);
  const previousAuditErrors = auditErrors.length;
  const append = context.mock.method(store, 'appendLog', () => { throw new Error('simulated audit storage failure'); });

  const printCount = printedPayloads.length;
  const printed = await request<{ status: string; id?: string }>('POST', '/v1/print', { apiKey: printKey, body: { text: '日志写入失败' } });
  assert.strictEqual(printed.status, 200);
  assert.strictEqual(printed.json.status, 'printed');
  assert.strictEqual(printed.json.id, undefined);
  assert.strictEqual(printedPayloads.length, printCount + 1);

  nextPrinterFailure = new PrinterError('sid_expired', '模拟 SID 过期');
  const failed = await request<ErrorResponse<{ log_id?: string }>>('POST', '/v1/print', { apiKey: printKey, body: { text: '打印失败' } });
  assert.strictEqual(failed.status, 409);
  assert.strictEqual(failed.json.error.code, 'sid_expired');
  assert.strictEqual(failed.json.error.log_id, undefined);

  const confirmed = await request('POST', `/v1/verifications/${credentialUpdate.json.verification_id}/confirm`, { body: { code: verificationCode } });
  assert.strictEqual(confirmed.status, 200);
  const created = await request<CreatedKeyResponse>('POST', '/v1/keys', { apiKey: adminKey, body: { name: '备用调用方' } });
  assert.strictEqual(created.status, 201);
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: created.json.api_key.key })).status, 200);
  const reopenedStore = createStore({ dataDirectory });
  try { assert.strictEqual(reopenedStore.getDevice(deviceId)?.sid, updatedSid); }
  finally { reopenedStore.close(); }
  assert.strictEqual(append.mock.callCount(), 4);
  const failures = auditErrors.slice(previousAuditErrors);
  assert.strictEqual(failures.length, 4);
  assert.ok(failures.every(({ message, detail }) => message.includes('审计日志写入失败') && detail === 'simulated audit storage failure'));

  const logsAfter = await request<LogsResponse>('GET', '/v1/logs', { apiKey: adminKey });
  assert.strictEqual(logsAfter.status, 200);
  assert.deepStrictEqual(logsAfter.json, logsBefore.json);
});

test('credential updates require a code printed with the new SID', async () => {
  const requested = await request<VerificationResponse>('POST', '/v1/device/verifications', { apiKey: adminKey, body: { sid: 'sid-renewed-value', account_type: 4, account_id: '716206120', sub_account_id: '29206424' } });
  assert.strictEqual(requested.status, 202);
  assert.strictEqual(lastPrintedPayload().sid, 'sid-renewed-value');
  const confirmed = await request<{ api_key?: unknown }>('POST', `/v1/verifications/${requested.json.verification_id}/confirm`, { body: { code: lastPrintedCode() } });
  assert.strictEqual(confirmed.status, 200);
  assert.strictEqual(confirmed.json.api_key, undefined);
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: adminKey })).status, 200);
  const printed = await request('POST', '/v1/print', { apiKey: printKey, body: { text: 'after update' } });
  assert.strictEqual(printed.status, 200);
  assert.strictEqual(lastPrintedPayload().sid, 'sid-renewed-value');
});

test('revoked keys stop working and the revocation is logged', async () => {
  const revoked = await request<{ api_key: { revoked_at: string | null } }>('DELETE', `/v1/keys/${printKeyId}`, { apiKey: adminKey });
  assert.strictEqual(revoked.status, 200);
  assert.ok(revoked.json.api_key.revoked_at);
  const denied = await request('POST', '/v1/print', { apiKey: printKey, body: { text: 'x' } });
  assert.strictEqual(denied.status, 401);
  const keyLogs = await request<ListResponse<{ event: string }>>('GET', '/v1/logs?type=key', { apiKey: adminKey });
  assert.deepStrictEqual(keyLogs.json.data.map((entry) => entry.event), ['key_revoked', 'key_created']);
});

test('registering a new device invalidates competing first-registration codes', async () => {
  const body = { ...deviceCredentials, sn: 'TEST-SN-CONCURRENT-REGISTRATION' };
  const first = await request<VerificationResponse>('POST', '/v1/devices', { body });
  const firstCode = lastPrintedCode();
  const competing = await request<VerificationResponse>('POST', '/v1/devices', { body });
  const competingCode = lastPrintedCode();
  assert.strictEqual(first.status, 202);
  assert.strictEqual(competing.status, 202);
  const confirmed = await request<CreatedKeyResponse>('POST', `/v1/verifications/${first.json.verification_id}/confirm`, { body: { code: firstCode } });
  assert.strictEqual(confirmed.status, 201);
  const result = await request('POST', `/v1/verifications/${competing.json.verification_id}/confirm`, { body: { code: competingCode } });
  assert.strictEqual(result.status, 410);
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: confirmed.json.api_key.key })).status, 200);
});

test('a confirmed key reset revokes the old keys and same-device codes but preserves logs and other devices', { timeout: 5000 }, async () => {
  const anotherPrintKey = await request<CreatedKeyResponse>('POST', '/v1/keys', { apiKey: adminKey, body: { name: '备用打印' } });
  const otherDevice = await request<VerificationResponse>('POST', '/v1/devices', { body: { ...deviceCredentials, sn: 'TEST-SN-OTHER' } });
  const otherConfirmed = await request<CreatedKeyResponse>('POST', `/v1/verifications/${otherDevice.json.verification_id}/confirm`, { body: { code: lastPrintedCode() } });
  assert.strictEqual(otherConfirmed.status, 201);
  const otherAdminKey = otherConfirmed.json.api_key.key;
  const previousLogs = store.queryLogs({ deviceId }).entries;

  const resetBody = { ...deviceCredentials, name: '新前台', sid: 'sid-after-reset', account_id: '123' };
  const previousPrintCount = printedPayloads.length;
  const absentConsent = await request<ErrorResponse<{ existing_device: boolean }>>('POST', '/v1/devices', { body: resetBody });
  assert.strictEqual(absentConsent.status, 409);
  assert.strictEqual(absentConsent.json.error.code, 'key_reset_confirmation_required');
  assert.strictEqual(absentConsent.json.error.existing_device, true);
  assert.strictEqual(printedPayloads.length, previousPrintCount);

  nextPrinterFailure = new PrinterError('printer_rejected', '模拟打印失败');
  const failedPrint = await request('POST', '/v1/devices', { body: { ...resetBody, confirm_reset: true } });
  assert.strictEqual(failedPrint.status, 502);

  const reset = await request<RegistrationResponse>('POST', '/v1/devices', { body: { ...resetBody, confirm_reset: true } });
  assert.strictEqual(reset.status, 202);
  assert.strictEqual(reset.json.existing_device, true);
  const resetCode = lastPrintedCode();
  const competingReset = await request<VerificationResponse>('POST', '/v1/devices', { body: { ...resetBody, confirm_reset: true } });
  assert.strictEqual(competingReset.status, 202);
  const competingCode = lastPrintedCode();
  const oldCredentialUpdate = await request<VerificationResponse>('POST', '/v1/device/verifications', { apiKey: adminKey, body: { ...resetBody, sid: 'sid-stale' } });
  assert.strictEqual(oldCredentialUpdate.status, 202);
  const oldCredentialCode = lastPrintedCode();

  const wrongCode = resetCode === '000000' ? '111111' : '000000';
  const wrong = await request('POST', `/v1/verifications/${reset.json.verification_id}/confirm`, { body: { code: wrongCode } });
  assert.strictEqual(wrong.status, 422);
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: adminKey })).status, 200);
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: anotherPrintKey.json.api_key.key })).status, 200);
  assert.strictEqual(store.getDevice(deviceId)?.sid, 'sid-renewed-value');

  const printingStarted = Promise.withResolvers<void>();
  const finishPrinting = Promise.withResolvers<void>();
  nextPrinterWait = () => {
    printingStarted.resolve();
    return finishPrinting.promise;
  };
  const inFlightReset = request('POST', '/v1/devices', { body: { ...resetBody, confirm_reset: true } });
  await printingStarted.promise;
  let rotated;
  try {
    rotated = await request<ConfirmedRegistrationResponse>('POST', `/v1/verifications/${reset.json.verification_id}/confirm`, { body: { code: resetCode } });
  } finally {
    finishPrinting.resolve();
  }
  assert.strictEqual((await inFlightReset).status, 410);
  assert.strictEqual(rotated.status, 201);
  assert.strictEqual(rotated.json.created_device, false);
  assert.strictEqual(rotated.json.device.id, deviceId);
  assert.strictEqual(rotated.json.device.name, '新前台');
  assert.strictEqual(rotated.json.device.account_id, '123');
  assert.strictEqual(rotated.json.api_key.role, 'admin');
  assert.strictEqual(store.getDevice(deviceId)?.sid, 'sid-after-reset');
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: adminKey })).status, 401);
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: anotherPrintKey.json.api_key.key })).status, 401);
  assert.strictEqual((await request('GET', '/v1/me', { apiKey: otherAdminKey })).status, 200);
  const list = await request<ListResponse<{ id: string; revoked_at: string | null }>>('GET', '/v1/keys', { apiKey: rotated.json.api_key.key });
  assert.deepStrictEqual(list.json.data.filter((key) => !key.revoked_at).map((key) => key.id), [rotated.json.api_key.id]);
  for (const previousLog of previousLogs) {
    assert.deepStrictEqual(store.queryLogs({ deviceId, logId: previousLog.id }).entries, [previousLog]);
  }
  const resetLog = await request<ListResponse<{ event: string }>>('GET', '/v1/logs?type=key&limit=1', { apiKey: rotated.json.api_key.key });
  assert.strictEqual(resetLog.json.data[0]?.event, 'keys_reset');
  const reopenedStore = createStore({ dataDirectory });
  try {
    assert.strictEqual(reopenedStore.authenticate(adminKey), null);
    assert.strictEqual(reopenedStore.authenticate(anotherPrintKey.json.api_key.key), null);
    assert.strictEqual(reopenedStore.authenticate(rotated.json.api_key.key)?.device.id, deviceId);
  } finally { reopenedStore.close(); }

  for (const [challenge, code] of [[reset, resetCode], [competingReset, competingCode], [oldCredentialUpdate, oldCredentialCode]] as const) {
    const stale = await request<ErrorResponse>('POST', `/v1/verifications/${challenge.json.verification_id}/confirm`, { body: { code } });
    assert.strictEqual(stale.status, 410);
    assert.strictEqual(stale.json.error.code, 'verification_not_found');
  }
  adminKey = rotated.json.api_key.key;
});

test('a key creation already waiting for the request body cannot outlive a reset', { timeout: 5000 }, async (context) => {
  const reset = await request<VerificationResponse>('POST', '/v1/devices', { body: { ...deviceCredentials, confirm_reset: true } });
  assert.strictEqual(reset.status, 202);
  const code = lastPrintedCode();
  const previousAdminKey = adminKey;
  const authenticate = store.authenticate;
  const authenticated = Promise.withResolvers<ReturnType<typeof authenticate>>();
  context.mock.method(store, 'authenticate', (plaintextKey: Parameters<typeof authenticate>[0]) => {
    const auth = authenticate(plaintextKey);
    if (plaintextKey === previousAdminKey) authenticated.resolve(auth);
    return auth;
  });

  const body = JSON.stringify({ name: '等待中的打印密钥' });
  const pendingRequest = http.request({
    host: '127.0.0.1',
    port: serverPort(),
    method: 'POST',
    path: '/v1/keys',
    headers: { Authorization: `Bearer ${previousAdminKey}`, 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) },
  });
  context.after(() => { pendingRequest.destroy(); });
  const received = new Promise<number | undefined>((resolve, reject) => {
    pendingRequest.once('error', reject);
    pendingRequest.once('response', (response) => {
      response.resume();
      resolve(response.statusCode);
    });
  });
  pendingRequest.flushHeaders();
  const oldAuth = await authenticated.promise;
  let rotated;
  try {
    rotated = await request<CreatedKeyResponse>('POST', `/v1/verifications/${reset.json.verification_id}/confirm`, { body: { code } });
  } finally {
    pendingRequest.end(body);
  }
  assert.strictEqual(await received, 401);
  assert.ok(oldAuth);
  assert.strictEqual(rotated.status, 201);
  const list = await request<ListResponse<{ name: string }>>('GET', '/v1/keys', { apiKey: rotated.json.api_key.key });
  assert.strictEqual(list.json.data.some((key) => key.name === '等待中的打印密钥'), false);
});

test('static files are whitelisted and the data directory is never served', async () => {
  const index = await request('GET', '/');
  assert.strictEqual(index.status, 200);
  assert.match(index.text, /id="root"/);
  assert.strictEqual((await request('GET', '/assets/index-test.js')).status, 200);
  assert.strictEqual((await request('GET', '/assets/missing.css')).status, 404);
  const storeFile = await request('GET', '/data/store.json');
  assert.strictEqual(storeFile.status, 404);
  assert.strictEqual((await request('GET', `/data/${DATABASE_FILENAME}`)).status, 404);
  assert.strictEqual((await request('GET', `/${DATABASE_FILENAME}`)).status, 404);
  const serverSource = await request('GET', '/server/store.js');
  assert.strictEqual(serverSource.status, 404);
  const typescriptSource = await request('GET', '/server/store.ts');
  assert.strictEqual(typescriptSource.status, 404);
});

test('the built-in image host serves uploads publicly for one hour and the editor proxy reports expiry', async () => {
  const registration = await request<VerificationResponse>('POST', '/v1/devices', { body: { ...deviceCredentials, sn: 'TEST-SN-IMAGE-HOST' } });
  assert.strictEqual(registration.status, 202);
  const confirmed = await request<CreatedKeyResponse>('POST', `/v1/verifications/${registration.json.verification_id}/confirm`, { body: { code: lastPrintedCode() } });
  assert.strictEqual(confirmed.status, 201);
  const imageKey = confirmed.json.api_key.key;
  const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01, 0x02]);

  assert.strictEqual((await request('POST', '/v1/images', { body: { data_url: `data:image/png;base64,${pngBytes.toString('base64')}` } })).status, 401);
  const rejected = await request<ErrorResponse>('POST', '/v1/images', { apiKey: imageKey, body: { data_url: 'data:image/webp;base64,UklGRg==' } });
  assert.strictEqual(rejected.status, 400);
  assert.strictEqual(rejected.json.error.code, 'invalid_image');

  const uploadedAt = imageHostTime;
  const uploaded = await request<{ url: string; expires_at: string }>('POST', '/v1/images', { apiKey: imageKey, body: { data_url: `data:image/png;base64,${pngBytes.toString('base64')}` } });
  assert.strictEqual(uploaded.status, 200);
  assert.match(uploaded.json.url, /^https:\/\/print\.example\.com\/images\/[A-Za-z0-9_-]{22}\.png$/);
  assert.strictEqual(uploaded.json.expires_at, new Date(uploadedAt + IMAGE_TTL_MS).toISOString());
  const imagePath = new URL(uploaded.json.url).pathname;

  await serverReady;
  const publicImage = await fetch(`http://127.0.0.1:${serverPort()}${imagePath}`);
  assert.strictEqual(publicImage.status, 200);
  assert.strictEqual(publicImage.headers.get('content-type'), 'image/png');
  assert.strictEqual(publicImage.headers.get('cache-control'), 'no-store');
  assert.deepStrictEqual(Buffer.from(await publicImage.arrayBuffer()), pngBytes);
  const head = await fetch(`http://127.0.0.1:${serverPort()}${imagePath}`, { method: 'HEAD' });
  assert.strictEqual(head.status, 200);
  assert.strictEqual(head.headers.get('content-length'), String(pngBytes.length));
  assert.strictEqual(await head.text(), '');

  const proxyPath = `/v1/image-proxy?url=${encodeURIComponent(uploaded.json.url)}`;
  const proxied = await fetch(`http://127.0.0.1:${serverPort()}${proxyPath}`, { headers: { Authorization: `Bearer ${imageKey}` } });
  assert.strictEqual(proxied.status, 200);
  assert.strictEqual(proxied.headers.get('x-image-expires-at'), uploaded.json.expires_at);
  assert.deepStrictEqual(Buffer.from(await proxied.arrayBuffer()), pngBytes);

  imageHostTime = uploadedAt + IMAGE_TTL_MS;
  try {
    assert.strictEqual((await request('GET', imagePath)).status, 404);
    const expired = await request<ErrorResponse>('GET', proxyPath, { apiKey: imageKey });
    assert.strictEqual(expired.status, 410);
    assert.strictEqual(expired.json.error.code, 'image_expired');
  } finally {
    imageHostTime = Date.now();
  }
  assert.strictEqual((await request('GET', '/images/not-a-stored-image.png')).status, 404);
});
