import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test, type TestContext } from 'node:test';
import { DATABASE_FILENAME } from './server/database.ts';
import type { ApiKey, Device, LogEntry } from './server/domain.ts';
import { createStore, hashSecret } from './server/store.ts';

const timestamp = '2026-01-01T00:00:00.000Z';
const device: Device = {
  id: 'dev_migration', name: 'Front counter', sn: 'TEST-SN', sid: 'example-printer-sid', accountType: 4,
  accountId: '123', subAccountId: '456', createdAt: timestamp, updatedAt: timestamp, verifiedAt: timestamp,
};
const adminSecret = 'wcp_fixture_active_key';
const revokedSecret = 'wcp_fixture_revoked_key';
const adminKey: ApiKey = {
  id: 'key_active', deviceId: device.id, name: 'Admin', role: 'admin', prefix: adminSecret.slice(0, 12),
  hash: hashSecret(adminSecret), createdAt: timestamp, createdByKeyId: null, lastUsedAt: null, revokedAt: null,
};
const revokedKey: ApiKey = {
  ...adminKey, id: 'key_revoked', name: 'Revoked print key', role: 'print', prefix: revokedSecret.slice(0, 12),
  hash: hashSecret(revokedSecret), createdByKeyId: adminKey.id, revokedAt: timestamp,
};
const printLog: LogEntry = {
  id: 'log_first', time: timestamp, deviceId: device.id, keyId: revokedKey.id, type: 'print', event: 'print',
  status: 'success', reference: 'order-123', summary: { nodes: 1, images: 0, qrCodes: 0, preview: 'Item' },
};

function makeDataDirectory(context: TestContext) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'wechat-printer-migration-'));
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }));
  return directory;
}

function writeLegacyStore(dataDirectory: string) {
  const contents = JSON.stringify({ version: 1, devices: [device], apiKeys: [adminKey, revokedKey] });
  fs.writeFileSync(path.join(dataDirectory, 'store.json'), contents);
  return contents;
}

test('imports legacy records once, keeps the full log history, and opens a copied database', (context) => {
  const dataDirectory = makeDataDirectory(context);
  const legacyStore = writeLegacyStore(dataDirectory);
  const history = [printLog, ...Array.from({ length: 5001 }, (_, index) => ({ ...printLog, id: `log_${index}` }))];
  const legacyLogs = history.map((entry) => JSON.stringify(entry)).join('\n') + '\n';
  const legacyLogPath = path.join(dataDirectory, 'logs.jsonl');
  fs.writeFileSync(legacyLogPath, legacyLogs);

  const store = createStore({ dataDirectory });
  try {
    assert.deepStrictEqual({ ...store.authenticate(adminSecret)?.device }, device);
    assert.strictEqual(store.authenticate(revokedSecret), null);
    assert.deepStrictEqual({ ...store.getKey(revokedKey.id) }, revokedKey);
    assert.deepStrictEqual(store.queryLogs({ deviceId: device.id, logId: printLog.id }).entries, [printLog]);
    const firstPage = store.queryLogs({ deviceId: device.id, limit: 2 });
    assert.deepStrictEqual(firstPage, { entries: history.slice(-2).reverse(), nextBeforeLogId: 'log_4999' });
    const secondPage = store.queryLogs({ deviceId: device.id, limit: 2, beforeLogId: firstPage.nextBeforeLogId });
    assert.deepStrictEqual(secondPage.entries, history.slice(-4, -2).reverse());
    store.renameDevice(device.id, 'Renamed');
    store.appendLog({ deviceId: device.id, type: 'device', event: 'renamed', status: 'success' });
  } finally { store.close(); }

  assert.strictEqual(fs.readFileSync(path.join(dataDirectory, 'store.json'), 'utf8'), legacyStore);
  assert.strictEqual(fs.readFileSync(legacyLogPath, 'utf8'), legacyLogs);
  const movedDirectory = makeDataDirectory(context);
  fs.cpSync(dataDirectory, movedDirectory, { recursive: true });
  const reopened = createStore({ dataDirectory: movedDirectory });
  try {
    assert.strictEqual(reopened.authenticate(adminSecret)?.device.name, 'Renamed');
    assert.strictEqual(reopened.listKeys(device.id).length, 2);
    assert.strictEqual(reopened.queryLogs({ deviceId: device.id }).entries[0]?.event, 'renamed');
    assert.deepStrictEqual(reopened.queryLogs({ deviceId: device.id, logId: printLog.id }).entries, [printLog]);
  } finally { reopened.close(); }
});

test('rolls back a partial legacy import and retries after repairing the source files', (context) => {
  const dataDirectory = makeDataDirectory(context);
  const legacyStore = writeLegacyStore(dataDirectory);
  const logPath = path.join(dataDirectory, 'logs.jsonl');
  const validLine = JSON.stringify(printLog) + '\n';
  const malformedLog = validLine + '{"id":';
  fs.writeFileSync(logPath, malformedLog);

  assert.throws(() => createStore({ dataDirectory }), /logs\.jsonl.*2/);
  assert.strictEqual(fs.readFileSync(logPath, 'utf8'), malformedLog);
  assert.strictEqual(fs.readFileSync(path.join(dataDirectory, 'store.json'), 'utf8'), legacyStore);
  const database = new DatabaseSync(path.join(dataDirectory, DATABASE_FILENAME), { readOnly: true });
  try {
    assert.strictEqual(database.prepare('PRAGMA user_version').get()?.user_version, 0);
    assert.strictEqual(database.prepare("SELECT count(*) AS tableCount FROM sqlite_schema WHERE type = 'table'").get()?.tableCount, 0);
  } finally { database.close(); }

  fs.writeFileSync(logPath, validLine);
  const store = createStore({ dataDirectory });
  try {
    assert.strictEqual(store.authenticate(adminSecret)?.device.id, device.id);
    assert.deepStrictEqual(store.queryLogs({ deviceId: device.id }).entries, [printLog]);
  } finally { store.close(); }

});

test('refuses a newer database schema without modifying it or falling back to legacy files', (context) => {
  const dataDirectory = makeDataDirectory(context);
  createStore({ dataDirectory }).close();
  const databasePath = path.join(dataDirectory, DATABASE_FILENAME);
  const database = new DatabaseSync(databasePath);
  try { database.exec('PRAGMA user_version = 999'); }
  finally { database.close(); }
  writeLegacyStore(dataDirectory);
  const contents = fs.readFileSync(databasePath);
  assert.throws(() => createStore({ dataDirectory }), /SQLite.*999/);
  assert.deepStrictEqual(fs.readFileSync(databasePath), contents);
});
