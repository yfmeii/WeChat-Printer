import type { Identity, Session } from '@/lib/contracts'

const sessionsKey = 'wechat-printer.sessions'
const legacyActiveDeviceKey = 'wechat-printer.active-device'

type SessionStorage = Pick<Storage, 'getItem' | 'setItem'>
type SessionUpdate = (sessions: Session[]) => Session[]

function readSavedSessions(getStorage: () => SessionStorage): Session[] | null {
  let storedValue: string | null
  try { storedValue = getStorage().getItem(sessionsKey) } catch { return null }
  let stored: unknown
  try { stored = JSON.parse(storedValue ?? 'null') } catch { return [] }
  const legacy = Array.isArray(stored)
  const items = legacy ? stored : stored && typeof stored === 'object' && 'sessions' in stored ? stored.sessions : null
  if (!Array.isArray(items)) return []

  const sessions = items.flatMap((item: unknown): Session[] => {
    if (!item || typeof item !== 'object' || !('deviceId' in item) || !('key' in item)) return []
    if (typeof item.deviceId !== 'string' || typeof item.key !== 'string' || !item.key) return []
    const session: Session = {
      key: item.key,
      deviceId: item.deviceId,
      deviceName: 'deviceName' in item && typeof item.deviceName === 'string' ? item.deviceName : '',
      keyName: 'keyName' in item && typeof item.keyName === 'string' ? item.keyName : '',
    }
    if ('role' in item && (item.role === 'admin' || item.role === 'print')) session.role = item.role
    if ('keyPrefix' in item && typeof item.keyPrefix === 'string') session.keyPrefix = item.keyPrefix
    return [session]
  })
  if (!legacy) return sessions

  // The first session is restored; legacy lists record the active device separately.
  try {
    const activeDevice = getStorage().getItem(legacyActiveDeviceKey)
    const activeIndex = sessions.findIndex(session => session.deviceId === activeDevice)
    if (activeIndex > 0) sessions.unshift(...sessions.splice(activeIndex, 1))
  } catch {
    // Saved keys remain usable without the active-device marker.
  }
  return sessions
}

export function createSessionStore(getStorage: () => SessionStorage = () => localStorage) {
  let sessions = readSavedSessions(getStorage) ?? []
  let pendingUpdates: SessionUpdate[] = []

  function updateSessions(update: SessionUpdate) {
    const savedSessions = readSavedSessions(getStorage)
    pendingUpdates.push(update)
    sessions = savedSessions === null
      ? update(sessions)
      : pendingUpdates.reduce((current, applyUpdate) => applyUpdate(current), savedSessions)

    if (savedSessions !== null) {
      try {
        getStorage().setItem(sessionsKey, JSON.stringify({ sessions }))
        pendingUpdates = []
      } catch {
        // Retain this page's changes until storage accepts writes again.
      }
    }
    return { sessions, persisted: pendingUpdates.length === 0 }
  }

  return {
    read: () => sessions,
    remember(key: string, { device, api_key: apiKey }: Identity, replacesDeviceKeys = false) {
      const session: Session = { key, deviceId: device.id, deviceName: device.name, keyName: apiKey.name, role: apiKey.role, keyPrefix: apiKey.prefix }
      return updateSessions(previous => [session, ...previous.filter(item => item.key !== key && (!replacesDeviceKeys || item.deviceId !== device.id))])
    },
    forget(key: string) {
      return updateSessions(previous => previous.filter(item => item.key !== key))
    },
  }
}

export interface SavedDevice {
  deviceId: string
  deviceName: string
  sessions: Session[]
}

/** Devices keep the order of their most recently saved key; keys keep their saved order within each device. */
export function groupSessionsByDevice(sessions: Session[]): SavedDevice[] {
  const devicesById = new Map<string, SavedDevice>()
  for (const session of sessions) {
    const savedDevice = devicesById.get(session.deviceId)
    if (savedDevice) {
      savedDevice.sessions.push(session)
      if (!savedDevice.deviceName) savedDevice.deviceName = session.deviceName
    } else {
      devicesById.set(session.deviceId, { deviceId: session.deviceId, deviceName: session.deviceName, sessions: [session] })
    }
  }
  return [...devicesById.values()]
}

export function getSessionKeyDetails(session: Session) {
  const roleLabel = session.role === 'admin' ? '管理' : session.role === 'print' ? '打印' : ''
  return [roleLabel, session.keyPrefix].filter(Boolean)
}

export function formatSessionKey(session: Session) {
  const keyName = session.keyName || 'API Key'
  const keyDetails = getSessionKeyDetails(session).join('，')
  return keyDetails ? `${keyName}（${keyDetails}）` : keyName
}
