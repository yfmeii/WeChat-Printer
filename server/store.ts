import crypto from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import { openDatabase, prepareInserts, runTransaction } from './database.ts';
import {
  API_KEY_DISPLAY_LENGTH,
  API_KEY_PREFIX,
  KEY_ROLES,
  isKeyRole,
  type ApiKey,
  type Auth,
  type Credentials,
  type Device,
  type KeyRole,
  type LogEntry,
  type LogType,
} from './domain.ts';

export { API_KEY_PREFIX, KEY_ROLES };
export type { ApiKey, Auth, Credentials, Device, KeyRole, LogEntry, LogType } from './domain.ts';

const LAST_USED_PERSIST_INTERVAL_MS = 60 * 1000;

type ApiKeyOptions = {
  deviceId: string;
  name: string;
  role: KeyRole;
  createdByKeyId?: string | null;
  createdAt?: string;
};

function randomIdentifier(prefix: string, byteLength: number) {
  return `${prefix}${crypto.randomBytes(byteLength).toString('hex')}`;
}

export function hashSecret(secret: unknown) {
  return crypto.createHash('sha256').update(String(secret)).digest('hex');
}

function generateApiKey() {
  return `${API_KEY_PREFIX}${crypto.randomBytes(24).toString('base64url')}`;
}

export function maskSecret(value: unknown, visibleStart = 4, visibleEnd = 3) {
  const text = String(value || '');
  if (text.length <= visibleStart + visibleEnd) return '•'.repeat(text.length);
  return `${text.slice(0, visibleStart)}…${text.slice(-visibleEnd)}`;
}

function verifiedCredentials(credentials: Credentials, verifiedAt: string) {
  return {
    sid: credentials.sid,
    accountType: credentials.accountType,
    accountId: credentials.accountId,
    subAccountId: credentials.subAccountId,
    updatedAt: verifiedAt,
    verifiedAt,
  };
}

/** Persists API keys as SHA-256 hashes and short display prefixes, never as plaintext. */
export function createStore({ dataDirectory, now = () => new Date() }: { dataDirectory: string; now?: () => Date }) {
  const database = openDatabase(dataDirectory);
  try {
    return createRepository(database, now);
  } catch (error) {
    database.close();
    throw error;
  }
}

function createRepository(database: DatabaseSync, now: () => Date) {
  const { insertDevice, insertKey, insertLog } = prepareInserts(database);
  const selectDevice = database.prepare('SELECT * FROM devices WHERE id = ?');
  const selectDeviceBySn = database.prepare('SELECT * FROM devices WHERE sn = ?');
  const updateDevice = database.prepare(`UPDATE devices SET name = ?, sid = ?, accountType = ?,
    accountId = ?, subAccountId = ?, updatedAt = ?, verifiedAt = ? WHERE id = ?`);
  const updateDeviceName = database.prepare('UPDATE devices SET name = ?, updatedAt = ? WHERE id = ? RETURNING *');
  const selectKey = database.prepare('SELECT * FROM api_keys WHERE id = ?');
  const selectKeysByDevice = database.prepare('SELECT * FROM api_keys WHERE deviceId = ? ORDER BY rowid');
  const selectActiveKeyByHash = database.prepare('SELECT * FROM api_keys WHERE hash = ? AND revokedAt IS NULL');
  const revokeDeviceKeys = database.prepare('UPDATE api_keys SET revokedAt = ? WHERE deviceId = ? AND revokedAt IS NULL');
  const setRevokedAt = database.prepare('UPDATE api_keys SET revokedAt = COALESCE(revokedAt, ?) WHERE deviceId = ? AND id = ? RETURNING *');
  const setLastUsedAt = database.prepare('UPDATE api_keys SET lastUsedAt = ? WHERE id = ?');
  const selectLogs = database.prepare(`SELECT entry FROM logs
    WHERE deviceId = $deviceId
      AND ($keyId IS NULL OR keyId = $keyId)
      AND ($type IS NULL OR type = $type)
      AND ($logId IS NULL OR id = $logId)
      AND sequence < COALESCE((SELECT sequence FROM logs WHERE id = $beforeLogId AND deviceId = $deviceId), 9223372036854775807)
    ORDER BY sequence DESC LIMIT $limit`);
  const timestamp = () => now().toISOString();

  function updateVerifiedDevice(device: Device) {
    updateDevice.run(device.name, device.sid, device.accountType, device.accountId,
      device.subAccountId, device.updatedAt, device.verifiedAt, device.id);
  }

  function getDevice(deviceId: string) {
    return (selectDevice.get(deviceId) as Device | undefined) ?? null;
  }

  function findDeviceBySn(sn: string) {
    return (selectDeviceBySn.get(sn) as Device | undefined) ?? null;
  }

  function saveDeviceCredentials({ deviceId, credentials }: { deviceId: string; credentials: Credentials }) {
    return runTransaction(database, () => {
      const existingDevice = getDevice(deviceId);
      if (!existingDevice || existingDevice.sn !== credentials.sn) return null;
      const device = { ...existingDevice, ...verifiedCredentials(credentials, timestamp()) };
      updateVerifiedDevice(device);
      return device;
    });
  }

  function registerVerifiedDevice({ credentials, name, keyName, existingDeviceId }: {
    credentials: Credentials;
    name: string;
    keyName: string;
    existingDeviceId: string | null;
  }) {
    return runTransaction(database, () => {
      const existingDevice = findDeviceBySn(credentials.sn);
      if ((existingDevice?.id ?? null) !== existingDeviceId) return null;

      const currentTime = timestamp();
      const device = existingDevice ? {
        ...existingDevice,
        name: name || existingDevice.name,
        ...verifiedCredentials(credentials, currentTime),
      } : {
        id: randomIdentifier('dev_', 5),
        name: name || `小票机 ${credentials.sn.slice(-4)}`,
        sn: credentials.sn,
        createdAt: currentTime,
        ...verifiedCredentials(credentials, currentTime),
      };
      if (existingDevice) {
        updateVerifiedDevice(device);
        revokeDeviceKeys.run(currentTime, device.id);
      } else {
        insertDevice(device);
      }
      const { apiKey, plaintextKey } = buildApiKey({ deviceId: device.id, name: keyName, role: KEY_ROLES.admin, createdAt: currentTime });
      insertKey(apiKey);
      return { device, apiKey, plaintextKey, created: !existingDevice };
    });
  }

  function renameDevice(deviceId: string, name: string) {
    return (updateDeviceName.get(name, timestamp(), deviceId) as Device | undefined) ?? null;
  }

  function buildApiKey({ deviceId, name, role, createdByKeyId = null, createdAt = timestamp() }: ApiKeyOptions) {
    if (!isKeyRole(role)) throw new Error('未知的密钥类型');
    const plaintextKey = generateApiKey();
    const apiKey: ApiKey = {
      id: randomIdentifier('key_', 5),
      deviceId,
      name,
      role,
      prefix: plaintextKey.slice(0, API_KEY_DISPLAY_LENGTH),
      hash: hashSecret(plaintextKey),
      createdAt,
      createdByKeyId,
      lastUsedAt: null,
      revokedAt: null,
    };
    return { apiKey, plaintextKey };
  }

  function createApiKey(options: ApiKeyOptions) {
    if (!getDevice(options.deviceId)) throw new Error('设备不存在');
    const { apiKey, plaintextKey } = buildApiKey(options);
    insertKey(apiKey);
    return { apiKey, plaintextKey };
  }

  function authenticate(plaintextKey: unknown): Auth | null {
    if (typeof plaintextKey !== 'string' || !plaintextKey.startsWith(API_KEY_PREFIX)) return null;
    const hash = hashSecret(plaintextKey);
    const apiKey = selectActiveKeyByHash.get(hash) as ApiKey | undefined;
    if (!apiKey) return null;
    const device = getDevice(apiKey.deviceId);
    if (!device) return null;
    const currentTime = now();
    const lastUsedTime = apiKey.lastUsedAt ? Date.parse(apiKey.lastUsedAt) : -Infinity;
    if (currentTime.getTime() - lastUsedTime >= LAST_USED_PERSIST_INTERVAL_MS) {
      apiKey.lastUsedAt = currentTime.toISOString();
      setLastUsedAt.run(apiKey.lastUsedAt, apiKey.id);
    }
    return { apiKey, device };
  }

  function listKeys(deviceId: string) {
    return selectKeysByDevice.all(deviceId) as ApiKey[];
  }

  function getKey(keyId: string) {
    return (selectKey.get(keyId) as ApiKey | undefined) ?? null;
  }

  function revokeKey(deviceId: string, keyId: string) {
    return (setRevokedAt.get(timestamp(), deviceId, keyId) as ApiKey | undefined) ?? null;
  }

  function appendLog(entry: Omit<LogEntry, 'id' | 'time'>) {
    const logEntry: LogEntry = { id: randomIdentifier('log_', 6), time: timestamp(), ...entry };
    insertLog(logEntry);
    return logEntry;
  }

  function queryLogs({ deviceId, keyId = null, type = null, logId = null, limit = 50, beforeLogId = null }: {
    deviceId: string;
    keyId?: string | null;
    type?: LogType | null;
    logId?: string | null;
    limit?: number;
    beforeLogId?: string | null;
  }) {
    const results = selectLogs.all({ $deviceId: deviceId, $keyId: keyId, $type: type, $logId: logId,
      $beforeLogId: beforeLogId, $limit: limit + 1 });
    const hasMore = results.length > limit;
    const page = results.slice(0, limit).map(({ entry }) => JSON.parse(String(entry)) as LogEntry);
    return { entries: page, nextBeforeLogId: hasMore ? page.at(-1)?.id ?? null : null };
  }

  return {
    close: () => database.close(),
    getDevice,
    findDeviceBySn,
    registerVerifiedDevice,
    saveDeviceCredentials,
    renameDevice,
    createApiKey,
    authenticate,
    listKeys,
    getKey,
    revokeKey,
    appendLog,
    queryLogs,
  };
}

export type Store = ReturnType<typeof createStore>;
