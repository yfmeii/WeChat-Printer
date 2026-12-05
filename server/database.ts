import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { isLogEntry, isStoreState, type ApiKey, type Device, type LogEntry } from './domain.ts';

export const DATABASE_FILENAME = 'wechat-printer.sqlite';

function hasFileErrorCode(error: unknown, code: string) {
  return error instanceof Error && 'code' in error && error.code === code;
}

function readLegacyFile(dataDirectory: string, filename: string) {
  try {
    return fs.readFileSync(path.join(dataDirectory, filename), 'utf8');
  } catch (error) {
    if (hasFileErrorCode(error, 'ENOENT')) return null;
    throw new Error(`无法读取 ${filename}。`, { cause: error });
  }
}

export function runTransaction<Result>(database: DatabaseSync, operation: () => Result): Result {
  database.exec('BEGIN IMMEDIATE');
  try {
    const result = operation();
    database.exec('COMMIT');
    return result;
  } catch (error) {
    try { database.exec('ROLLBACK'); } catch { /* Preserve the original error if SQLite already rolled back. */ }
    throw error;
  }
}

export function prepareInserts(database: DatabaseSync) {
  const insertDevice = database.prepare(`INSERT INTO devices
    (id, name, sn, sid, accountType, accountId, subAccountId, createdAt, updatedAt, verifiedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertKey = database.prepare(`INSERT INTO api_keys
    (id, deviceId, name, role, prefix, hash, createdAt, createdByKeyId, lastUsedAt, revokedAt)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const insertLog = database.prepare('INSERT INTO logs (id, deviceId, keyId, type, entry) VALUES (?, ?, ?, ?, ?)');
  return {
    insertDevice(device: Device) {
      insertDevice.run(device.id, device.name, device.sn, device.sid, device.accountType, device.accountId,
        device.subAccountId, device.createdAt, device.updatedAt, device.verifiedAt);
    },
    insertKey(key: ApiKey) {
      insertKey.run(key.id, key.deviceId, key.name, key.role, key.prefix, key.hash, key.createdAt,
        key.createdByKeyId, key.lastUsedAt, key.revokedAt);
    },
    insertLog(entry: LogEntry) {
      insertLog.run(entry.id, entry.deviceId, entry.keyId ?? null, entry.type, JSON.stringify(entry));
    },
  };
}

function importLegacyFiles(database: DatabaseSync, dataDirectory: string) {
  const inserts = prepareInserts(database);
  const storeContents = readLegacyFile(dataDirectory, 'store.json');
  if (storeContents !== null) {
    let state: unknown;
    try { state = JSON.parse(storeContents); }
    catch { throw new Error('无法迁移 store.json：JSON 格式无效。'); }
    if (!isStoreState(state)) throw new Error('无法迁移 store.json：数据格式无效或版本不受支持。');
    for (const device of state.devices) inserts.insertDevice(device);
    for (const key of state.apiKeys) inserts.insertKey(key);
  }

  const logContents = readLegacyFile(dataDirectory, 'logs.jsonl');
  if (logContents === null) return;
  let lineNumber = 0;
  for (const line of logContents.split('\n')) {
    lineNumber += 1;
    if (!line.trim()) continue;
    let entry: unknown;
    try { entry = JSON.parse(line); }
    catch { throw new Error(`无法迁移 logs.jsonl：第 ${lineNumber} 行不是有效的 JSON。`); }
    if (!isLogEntry(entry)) throw new Error(`无法迁移 logs.jsonl：第 ${lineNumber} 行的日志格式无效。`);
    try { inserts.insertLog(entry); }
    catch (error) { throw new Error(`无法迁移 logs.jsonl：第 ${lineNumber} 行无法写入。`, { cause: error }); }
  }
}

const schemaMigrations = [
  (database: DatabaseSync, dataDirectory: string) => {
    database.exec(`
      CREATE TABLE devices (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        sn TEXT NOT NULL UNIQUE,
        sid TEXT NOT NULL,
        accountType REAL NOT NULL,
        accountId TEXT NOT NULL,
        subAccountId TEXT NOT NULL,
        createdAt TEXT NOT NULL,
        updatedAt TEXT NOT NULL,
        verifiedAt TEXT NOT NULL
      ) STRICT;
      CREATE TABLE api_keys (
        id TEXT PRIMARY KEY,
        deviceId TEXT NOT NULL REFERENCES devices(id),
        name TEXT NOT NULL,
        role TEXT NOT NULL CHECK (role IN ('admin', 'print')),
        prefix TEXT NOT NULL,
        hash TEXT NOT NULL UNIQUE,
        createdAt TEXT NOT NULL,
        createdByKeyId TEXT,
        lastUsedAt TEXT,
        revokedAt TEXT
      ) STRICT;
      CREATE INDEX api_keys_by_device ON api_keys (deviceId);
      CREATE TABLE logs (
        sequence INTEGER PRIMARY KEY,
        id TEXT NOT NULL UNIQUE,
        deviceId TEXT NOT NULL,
        keyId TEXT,
        type TEXT NOT NULL CHECK (type IN ('print', 'device', 'key')),
        entry TEXT NOT NULL CHECK (json_valid(entry))
      ) STRICT;
      CREATE INDEX logs_by_device ON logs (deviceId, sequence);
    `);
    importLegacyFiles(database, dataDirectory);
  },
];

export function openDatabase(dataDirectory: string) {
  fs.mkdirSync(dataDirectory, { recursive: true, mode: 0o700 });
  const databasePath = path.join(dataDirectory, DATABASE_FILENAME);
  try { fs.closeSync(fs.openSync(databasePath, 'wx', 0o600)); }
  catch (error) { if (!hasFileErrorCode(error, 'EEXIST')) throw error; }

  const database = new DatabaseSync(databasePath);
  try {
    database.exec('PRAGMA busy_timeout = 5000; PRAGMA synchronous = FULL;');
    runTransaction(database, () => {
      const version = database.prepare('PRAGMA user_version').get()?.user_version;
      if (typeof version !== 'number' || version < 0 || version > schemaMigrations.length) {
        throw new Error(`SQLite 数据版本 ${version} 不受支持，请使用兼容的程序版本。`);
      }
      for (const [index, migrate] of schemaMigrations.entries()) {
        if (index < version) continue;
        migrate(database, dataDirectory);
        database.exec(`PRAGMA user_version = ${index + 1}`);
      }
    });
    return database;
  } catch (error) {
    database.close();
    throw error;
  }
}
