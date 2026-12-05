import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { DATABASE_FILENAME } from './server/database.ts';
import { createStore, KEY_ROLES } from './server/store.ts';
import { createVerificationRegistry, VerificationError } from './server/verification.ts';
import { createImageHost, isPrivateAddress } from './server/image-host.ts';
import { rootFromRequestBody, summarizeRoot } from './server/print-payload.ts';

const credentials = { sn: 'SN', sid: 'sid-before', accountType: 4, accountId: '123', subAccountId: '456' };
const PNG_SIGNATURE_DATA_URL = `data:image/png;base64,${Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]).toString('base64')}`;

test('without a public URL the image host rejects uploads', async (context) => {
  const storageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-printer-images-'));
  const imageHost = createImageHost({ storageDirectory });
  context.after(() => {
    imageHost.close();
    fs.rmSync(storageDirectory, { recursive: true, force: true });
  });
  await assert.rejects(imageHost.upload(PNG_SIGNATURE_DATA_URL), { code: 'image_host_unavailable' });
  assert.deepEqual(fs.readdirSync(storageDirectory), []);
});

test('the built-in image host serves uploads under the public URL until they expire', async () => {
  const storageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-printer-images-'));
  let currentTime = Date.UTC(2026, 11, 4, 8, 0, 0);
  const imageHost = createImageHost({ publicBaseUrl: 'https://print.example.com/receipts', storageDirectory, now: () => currentTime });
  try {
    const uploaded = await imageHost.upload(PNG_SIGNATURE_DATA_URL);
    assert.match(uploaded.url, /^https:\/\/print\.example\.com\/receipts\/images\/[A-Za-z0-9_-]{22}\.png$/);
    assert.equal(uploaded.expiresAt, currentTime + 3_600_000);
    const fileName = imageHost.hostedFileNameFromUrl(uploaded.url);
    assert.ok(fileName);
    assert.equal(imageHost.hostedFileNameFromUrl(uploaded.url.replace('print.example.com', 'other.example.com')), null);
    assert.equal(imageHost.hostedFileNameFromUrl('https://print.example.com/receipts/images/../store.json'), null);

    const hostedImage = await imageHost.readHostedImage(fileName);
    assert.equal(hostedImage?.contentType, 'image/png');
    assert.equal(hostedImage?.expiresAt, uploaded.expiresAt);

    currentTime = uploaded.expiresAt - 1;
    assert.ok(await imageHost.readHostedImage(fileName));
    currentTime = uploaded.expiresAt;
    assert.equal(await imageHost.readHostedImage(fileName), null);
    assert.deepEqual(fs.readdirSync(storageDirectory), []);
  } finally {
    imageHost.close();
    fs.rmSync(storageDirectory, { recursive: true, force: true });
  }
});

test('the built-in image host rejects formats it cannot serve and invalid public URLs', async () => {
  const storageDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-printer-images-'));
  const imageHost = createImageHost({ publicBaseUrl: 'https://print.example.com', storageDirectory });
  try {
    await assert.rejects(imageHost.upload('data:image/webp;base64,UklGRg=='), { code: 'invalid_image' });
    await assert.rejects(imageHost.upload('data:image/png;base64,QUJD'), { code: 'invalid_image' });
    assert.deepEqual(fs.readdirSync(storageDirectory), []);
  } finally {
    imageHost.close();
    fs.rmSync(storageDirectory, { recursive: true, force: true });
  }
  for (const publicBaseUrl of ['ftp://print.example.com', 'https://user:pass@print.example.com', 'https://print.example.com/?token=1']) {
    assert.throws(() => createImageHost({ publicBaseUrl, storageDirectory }), /WECHAT_PRINTER_PUBLIC_URL/);
  }
});

function registrationIntent(sn = credentials.sn) {
  return {
    sn,
    purpose: 'register',
    payload: { credentials: { ...credentials, sn }, name: '测试设备', existingDeviceId: null },
  } as const;
}

test('codes expire after the TTL', () => {
  let currentTime = 1_000;
  const registry = createVerificationRegistry({ now: () => currentTime, ttlMs: 500, cooldownMs: 0 });
  const issued = registry.issue(registrationIntent());
  assert.match(issued.code, /^\d{6}$/);
  registry.markPrinted(issued.verificationId);
  currentTime += 600;
  assert.throws(() => registry.confirm(issued.verificationId, issued.code), (error) => error instanceof VerificationError && error.code === 'verification_not_found');
});

test('the same SN cannot request a new code during the cooldown', () => {
  let currentTime = 0;
  const registry = createVerificationRegistry({ now: () => currentTime, cooldownMs: 60_000 });
  registry.issue(registrationIntent());
  assert.throws(() => registry.issue(registrationIntent()), (error) => error instanceof VerificationError && error.code === 'rate_limited' && error.details.retryAfterSeconds === 60);
  currentTime += 60_000;
  assert.doesNotThrow(() => registry.issue(registrationIntent()));
});

test('five wrong attempts invalidate the code', () => {
  const registry = createVerificationRegistry({ cooldownMs: 0 });
  const issued = registry.issue(registrationIntent());
  registry.markPrinted(issued.verificationId);
  const wrongCode = issued.code === '123456' ? '654321' : '123456';
  for (let attempt = 1; attempt <= 4; attempt += 1) {
    assert.throws(() => registry.confirm(issued.verificationId, wrongCode), (error) => error instanceof VerificationError && error.code === 'invalid_code');
  }
  assert.throws(() => registry.confirm(issued.verificationId, wrongCode), (error) => error instanceof VerificationError && error.code === 'too_many_attempts');
  assert.throws(() => registry.confirm(issued.verificationId, issued.code), (error) => error instanceof VerificationError && error.code === 'verification_not_found');
});

test('cancelling a verification releases the cooldown', () => {
  const registry = createVerificationRegistry({ cooldownMs: 60_000 });
  const issued = registry.issue(registrationIntent());
  registry.cancel(issued.verificationId);
  assert.doesNotThrow(() => registry.issue(registrationIntent()));
});

test('invalidating a serial number drops its pending codes without clearing the cooldown', () => {
  let currentTime = 0;
  const registry = createVerificationRegistry({ now: () => currentTime });
  const printed = registry.issue(registrationIntent());
  registry.markPrinted(printed.verificationId);
  currentTime += 60_000;
  const printing = registry.issue({
    sn: credentials.sn,
    purpose: 'update_credentials',
    payload: {
      credentials: { ...credentials, sid: 'sid-after' },
      deviceId: 'dev_test',
      requestedBy: { keyId: 'key_test', keyName: '管理密钥', keyPrefix: 'wcp_test' },
    },
  });
  assert.throws(() => registry.confirm(printing.verificationId, printing.code), (error) => error instanceof VerificationError && error.code === 'verification_not_found');
  const other = registry.issue(registrationIntent('OTHER'));
  registry.markPrinted(other.verificationId);

  registry.invalidateForSn('SN');
  assert.throws(() => registry.confirm(printed.verificationId, printed.code), (error) => error instanceof VerificationError && error.code === 'verification_not_found');
  assert.throws(() => registry.markPrinted(printing.verificationId), (error) => error instanceof VerificationError && error.code === 'verification_not_found');
  assert.throws(() => registry.issue(registrationIntent()), (error) => error instanceof VerificationError && error.code === 'rate_limited');
  assert.strictEqual(registry.confirm(other.verificationId, other.code).sn, 'OTHER');
});

test('a failed key reset rolls back and a successful reset survives reopening the database', (context) => {
  const dataDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-printer-rotation-'));
  let currentTime = new Date('2026-01-01T00:00:00.000Z');
  const store = createStore({ dataDirectory, now: () => currentTime });
  const database = new DatabaseSync(path.join(dataDirectory, DATABASE_FILENAME));
  context.after(() => {
    database.close();
    store.close();
    fs.rmSync(dataDirectory, { recursive: true, force: true });
  });
  const initial = store.registerVerifiedDevice({ credentials, name: '原设备', keyName: '原管理密钥', existingDeviceId: null });
  assert.ok(initial);
  const deviceId = initial.device.id;
  const print = store.createApiKey({ deviceId, name: '打印', role: KEY_ROLES.print });
  const other = store.registerVerifiedDevice({ credentials: { ...credentials, sn: 'OTHER' }, name: '', keyName: '其他管理密钥', existingDeviceId: null });
  assert.ok(other);
  currentTime = new Date('2026-01-01T00:01:00.000Z');
  const reset = { credentials: { ...credentials, sid: 'sid-after' }, name: '更新设备', keyName: '新管理密钥', existingDeviceId: deviceId };

  database.exec(`CREATE TRIGGER reject_key_insert BEFORE INSERT ON api_keys
    BEGIN SELECT raise(ABORT, 'mock write failure'); END`);
  assert.throws(() => store.registerVerifiedDevice(reset), /mock write failure/);
  assert.strictEqual(store.getDevice(deviceId)?.sid, 'sid-before');
  assert.deepStrictEqual(store.listKeys(deviceId).map((key) => key.revokedAt), [null, null]);

  database.exec('DROP TRIGGER reject_key_insert');
  const rotated = store.registerVerifiedDevice(reset);
  assert.ok(rotated);
  assert.strictEqual(rotated.created, false);
  const reloaded = createStore({ dataDirectory, now: () => currentTime });
  try {
    assert.strictEqual(reloaded.getDevice(deviceId)?.sid, 'sid-after');
    assert.strictEqual(reloaded.getDevice(deviceId)?.createdAt, initial.device.createdAt);
    assert.strictEqual(reloaded.authenticate(initial.plaintextKey), null);
    assert.strictEqual(reloaded.authenticate(print.plaintextKey), null);
    assert.strictEqual(reloaded.authenticate(rotated.plaintextKey)?.apiKey.role, KEY_ROLES.admin);
    assert.ok(reloaded.authenticate(other.plaintextKey));
  } finally { reloaded.close(); }
});

test('private network addresses are blocked for the image proxy', () => {
  ['127.0.0.1', '10.0.0.11', '172.16.5.4', '192.168.1.1', '169.254.169.254', '::1', 'fd00::1', '::ffff:127.0.0.1'].forEach((address) => {
    assert.strictEqual(isPrivateAddress(address), true, address);
  });
  ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111'].forEach((address) => assert.strictEqual(isPrivateAddress(address), false, address));
});

test('text payloads strip unprintable characters and summaries stay short', () => {
  const root = rootFromRequestBody({ ad_content: { user_define_template: { root: [{ text: { column: [{ value: '你好😀' }] } }] } } });
  const firstNode = root[0];
  assert.ok(firstNode && 'text' in firstNode);
  assert.strictEqual(firstNode.text?.column?.[0]?.value, '你好');
  const summary = summarizeRoot([{ text: { column: [{ value: 'x'.repeat(100) }] } }, { icon: { type: 1, value: 'https://a' } }]);
  assert.strictEqual(summary.qrCodes, 1);
  assert.ok(summary.preview.length <= 61);
});

test('summaries keep the first nonblank line of the first node with text', () => {
  const summary = summarizeRoot([
    { text: { column: [{ value: '__EOL__' }] } },
    { icon: { type: 3, value: 'https://example.com/logo.png' } },
    { content: { lines: { linelist: [{ column: ['', ' '] }, { column: ['\n街角咖啡', '店'] }] } } },
    { text: { column: [{ value: '订单 #1001' }] } },
  ]);
  assert.strictEqual(summary.firstLine, '街角咖啡 店');
  assert.strictEqual(summary.images, 1);
  assert.strictEqual(summarizeRoot([{ text: { column: [{ value: '第一行\n第二行' }] } }]).firstLine, '第一行');
  assert.strictEqual(summarizeRoot([{ icon: { type: 1, value: 'https://a' } }]).firstLine, '');
});
