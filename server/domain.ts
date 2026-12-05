export const STORE_VERSION = 1;
export const API_KEY_PREFIX = 'wcp_';
export const API_KEY_DISPLAY_LENGTH = 12;
export const KEY_ROLES = Object.freeze({ admin: 'admin', print: 'print' } as const);

export type KeyRole = typeof KEY_ROLES[keyof typeof KEY_ROLES];

export type Credentials = {
  sn: string;
  sid: string;
  accountType: number;
  accountId: string;
  subAccountId: string;
};

export type Device = Credentials & {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  verifiedAt: string;
};

export type ApiKey = {
  id: string;
  deviceId: string;
  name: string;
  role: KeyRole;
  prefix: string;
  hash: string;
  createdAt: string;
  createdByKeyId: string | null;
  lastUsedAt: string | null;
  revokedAt: string | null;
};

export type Auth = { apiKey: ApiKey; device: Device };

export type LogType = 'print' | 'device' | 'key';
type LogSummary = { nodes: number; images: number; qrCodes: number; preview: string; firstLine?: string };

export type LogEntry = {
  id: string;
  time: string;
  type: LogType;
  event: string;
  status: 'success' | 'failed';
  deviceId: string;
  channel?: 'console' | 'api' | null;
  keyId?: string | null;
  keyName?: string | null;
  keyPrefix?: string | null;
  ip?: string | null;
  reference?: string | null;
  message?: string | null;
  errorCode?: string | null;
  summary?: LogSummary | null;
  /** Print template nodes as sent to the printer; absent for non-print logs and older print logs. */
  root?: unknown[] | null;
};

export type StoreState = { version: typeof STORE_VERSION; devices: Device[]; apiKeys: ApiKey[] };

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isNonemptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function isTimestamp(value: unknown): value is string {
  return typeof value === 'string' && Number.isFinite(Date.parse(value));
}

export function isKeyRole(value: unknown): value is KeyRole {
  return value === KEY_ROLES.admin || value === KEY_ROLES.print;
}

function isDevice(value: unknown): value is Device {
  return isRecord(value)
    && isNonemptyString(value.id) && typeof value.name === 'string'
    && isNonemptyString(value.sn) && isNonemptyString(value.sid)
    && typeof value.accountType === 'number' && Number.isFinite(value.accountType)
    && typeof value.accountId === 'string' && typeof value.subAccountId === 'string'
    && isTimestamp(value.createdAt) && isTimestamp(value.updatedAt) && isTimestamp(value.verifiedAt);
}

function isApiKey(value: unknown): value is ApiKey {
  return isRecord(value)
    && isNonemptyString(value.id) && isNonemptyString(value.deviceId) && typeof value.name === 'string'
    && isKeyRole(value.role)
    && typeof value.prefix === 'string' && value.prefix.startsWith(API_KEY_PREFIX) && value.prefix.length === API_KEY_DISPLAY_LENGTH
    && typeof value.hash === 'string' && /^[a-f0-9]{64}$/.test(value.hash)
    && isTimestamp(value.createdAt)
    && (value.createdByKeyId === null || typeof value.createdByKeyId === 'string')
    && (value.lastUsedAt === null || isTimestamp(value.lastUsedAt))
    && (value.revokedAt === null || isTimestamp(value.revokedAt));
}

export function isStoreState(value: unknown): value is StoreState {
  if (!isRecord(value) || value.version !== STORE_VERSION
    || !Array.isArray(value.devices) || !value.devices.every(isDevice)
    || !Array.isArray(value.apiKeys) || !value.apiKeys.every(isApiKey)) return false;

  const deviceIds = new Set(value.devices.map((device) => device.id));
  return deviceIds.size === value.devices.length
    && new Set(value.devices.map((device) => device.sn)).size === value.devices.length
    && new Set(value.apiKeys.map((key) => key.id)).size === value.apiKeys.length
    && new Set(value.apiKeys.map((key) => key.hash)).size === value.apiKeys.length
    && value.apiKeys.every((key) => deviceIds.has(key.deviceId));
}

function isLogSummary(value: unknown): value is LogSummary {
  return isRecord(value)
    && [value.nodes, value.images, value.qrCodes].every(
      (count) => typeof count === 'number' && Number.isInteger(count) && count >= 0,
    )
    && typeof value.preview === 'string'
    && (value.firstLine === undefined || typeof value.firstLine === 'string');
}

export function isLogEntry(value: unknown): value is LogEntry {
  return isRecord(value)
    && isNonemptyString(value.id) && isNonemptyString(value.deviceId) && isTimestamp(value.time)
    && (value.type === 'print' || value.type === 'device' || value.type === 'key')
    && typeof value.event === 'string'
    && (value.status === 'success' || value.status === 'failed')
    && (value.channel == null || value.channel === 'console' || value.channel === 'api')
    && [value.keyId, value.keyName, value.keyPrefix, value.ip, value.reference, value.message, value.errorCode]
      .every((field) => field == null || typeof field === 'string')
    && (value.summary == null || isLogSummary(value.summary))
    && (value.root == null || Array.isArray(value.root));
}
