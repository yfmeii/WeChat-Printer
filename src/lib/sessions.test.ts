import test from 'node:test'
import assert from 'node:assert/strict'
import type { Identity, Session } from './contracts'
import { createSessionStore, groupSessionsByDevice } from './sessions.ts'

const sessionsKey = 'wechat-printer.sessions'
const activeDeviceKey = 'wechat-printer.active-device'

function createStorage() {
  const values = new Map<string, string>()
  return {
    blockWrites: false,
    getItem(key: string) { return values.get(key) ?? null },
    setItem(key: string, value: string) {
      if (this.blockWrites) throw new DOMException('Storage quota exceeded', 'QuotaExceededError')
      values.set(key, value)
    },
  }
}

function createIdentity(deviceId: string, role: Identity['api_key']['role']): Identity {
  return {
    device: { id: deviceId, name: deviceId },
    api_key: {
      id: `${deviceId}-${role}`, name: `${role} key`, role, prefix: `${role}-prefix`,
      created_at: '', created_by_key_id: null, last_used_at: null, revoked_at: null,
    },
  }
}

test('migrates the legacy active device and restores the exact most recent key', () => {
  const storage = createStorage()
  const legacySessions: Session[] = [
    { key: 'other-key', deviceId: 'other', deviceName: 'Other device', keyName: 'Original key' },
    { key: 'admin-key', deviceId: 'printer', deviceName: 'Printer', keyName: 'Admin key' },
  ]
  storage.setItem(sessionsKey, JSON.stringify(legacySessions))
  storage.setItem(activeDeviceKey, 'printer')

  const store = createSessionStore(() => storage)
  assert.deepEqual(store.read(), [legacySessions[1], legacySessions[0]])
  store.remember('admin-key', createIdentity('printer', 'admin'))
  const { sessions, persisted } = store.remember('print-key', createIdentity('printer', 'print'))
  assert.equal(persisted, true)
  assert.deepEqual(sessions.map(({ key, role }) => [key, role]), [
    ['print-key', 'print'], ['admin-key', 'admin'], ['other-key', undefined],
  ])

  const restored = createSessionStore(() => storage)
  assert.deepEqual(restored.read(), sessions)
  assert.deepEqual(restored.forget('print-key').sessions.map(session => session.key), ['admin-key', 'other-key'])
  assert.equal(createSessionStore(() => storage).read()[0]?.key, 'admin-key')
})

test('keeps sign-in and sign-out effective while writes fail, then flushes both changes', () => {
  const storage = createStorage()
  const store = createSessionStore(() => storage)
  store.remember('admin-key', createIdentity('printer', 'admin'))
  storage.blockWrites = true

  const login = store.remember('print-key', createIdentity('printer', 'print'))
  assert.equal(login.persisted, false)
  assert.deepEqual(login.sessions.map(session => session.key), ['print-key', 'admin-key'])
  const logout = store.forget('admin-key')
  assert.equal(logout.persisted, false)
  assert.deepEqual(logout.sessions.map(session => session.key), ['print-key'])

  storage.blockWrites = false
  assert.equal(store.remember('other-key', createIdentity('other', 'admin')).persisted, true)
  assert.deepEqual(createSessionStore(() => storage).read().map(session => session.key), ['other-key', 'print-key'])
})

test('works without access to localStorage and preserves unseen keys when access returns', () => {
  const storage = createStorage()
  createSessionStore(() => storage).remember('admin-key', createIdentity('printer', 'admin'))
  let storageBlocked = true
  const store = createSessionStore(() => {
    if (storageBlocked) throw new DOMException('Storage access denied', 'SecurityError')
    return storage
  })
  assert.deepEqual(store.read(), [])
  assert.equal(store.remember('print-key', createIdentity('printer', 'print')).persisted, false)
  assert.deepEqual(store.read().map(session => session.key), ['print-key'])

  storageBlocked = false
  assert.equal(store.remember('print-key', createIdentity('printer', 'print')).persisted, true)
  assert.deepEqual(store.read().map(session => session.key), ['print-key', 'admin-key'])
})

test('groups saved keys by device in most recent order', () => {
  const savedSessions: Session[] = [
    { key: 'front-print', deviceId: 'front', deviceName: '', keyName: 'Print key' },
    { key: 'back-admin', deviceId: 'back', deviceName: 'Back office', keyName: 'Admin key' },
    { key: 'front-admin', deviceId: 'front', deviceName: 'Front desk', keyName: 'Admin key' },
  ]
  assert.deepEqual(groupSessionsByDevice(savedSessions).map(({ deviceId, deviceName, sessions }) => [deviceId, deviceName, sessions.map(session => session.key)]), [
    ['front', 'Front desk', ['front-print', 'front-admin']],
    ['back', 'Back office', ['back-admin']],
  ])
})

test('replaces only keys revoked by a confirmed device reset', () => {
  const storage = createStorage()
  const store = createSessionStore(() => storage)
  store.remember('admin-key', createIdentity('printer', 'admin'))
  store.remember('print-key', createIdentity('printer', 'print'))
  store.remember('other-key', createIdentity('other', 'print'))

  const reset = store.remember('new-key', createIdentity('printer', 'admin'), true)
  assert.deepEqual(reset.sessions.map(session => session.key), ['new-key', 'other-key'])
})
