// IndexedDB Wrapper using idb library
import { openDB } from 'idb'

const DB_NAME = 'oneunits-db'
const DB_VERSION = 1

const STORES = {
  auth: { keyPath: 'id' },
  profiles: { keyPath: 'userId' },
  contacts: { keyPath: 'contactUserId', indexes: ['lastMessageAt'] },
  messages: { keyPath: 'id', indexes: ['chatKey', 'createdAt'] },
  outbox: { keyPath: 'id', indexes: ['chatKey'] },
  drawings: { keyPath: 'id', autoIncrement: true },
  settings: { keyPath: 'key' },
}

let dbInstance = null

export async function getDB() {
  if (dbInstance) return dbInstance

  dbInstance = await openDB(DB_NAME, DB_VERSION, {
    upgrade(db) {
      Object.entries(STORES).forEach(([name, config]) => {
        if (!db.objectStoreNames.contains(name)) {
          const store = db.createObjectStore(name, { keyPath: config.keyPath, autoIncrement: config.autoIncrement })
          if (config.indexes) {
            config.indexes.forEach(idx => store.createIndex(idx, idx))
          }
        }
      })
    },
  })

  return dbInstance
}

// ===== Auth =====
export async function saveAuth(data) {
  const db = await getDB()
  return db.put('auth', { id: 'current', ...data })
}

export async function getAuth() {
  const db = await getDB()
  return db.get('auth', 'current')
}

export async function clearAuth() {
  const db = await getDB()
  return db.delete('auth', 'current')
}

// ===== Profiles =====
export async function saveProfile(profile) {
  const db = await getDB()
  return db.put('profiles', { ...profile, updatedAt: Date.now() })
}

export async function getProfile(userId) {
  const db = await getDB()
  return db.get('profiles', userId)
}

export async function getAllProfiles() {
  const db = await getDB()
  return db.getAll('profiles')
}

// ===== Contacts =====
export async function saveContact(contact) {
  const db = await getDB()
  return db.put('contacts', { ...contact, lastMessageAt: contact.lastMessageAt || Date.now() })
}

export async function getContacts(userId) {
  const db = await getDB()
  return db.getAllFromIndex('contacts', 'lastMessageAt')
}

export async function getContact(userId, contactUserId) {
  const db = await getDB()
  return db.get('contacts', contactUserId)
}

export async function deleteContact(contactUserId) {
  const db = await getDB()
  return db.delete('contacts', contactUserId)
}

// ===== Messages =====
export async function saveMessage(message) {
  const db = await getDB()
  return db.put('messages', { ...message, chatKey: getChatKey(message.senderId, message.recipientId) })
}

export async function saveMessages(messages) {
  const db = await getDB()
  const tx = db.transaction('messages', 'readwrite')
  await Promise.all(messages.map(m => tx.store.put({ ...m, chatKey: getChatKey(m.senderId, m.recipientId) })))
  return tx.done
}

export async function replaceChatMessages(chatKey, messages) {
  const db = await getDB()
  const tx = db.transaction('messages', 'readwrite')
  const existing = await tx.store.index('chatKey').getAllKeys(chatKey)
  await Promise.all(existing.map(k => tx.store.delete(k)))
  await Promise.all(messages.map(m => tx.store.put({ ...m, chatKey })))
  return tx.done
}

export async function getMessages(chatKey, limit = 50, offset = 0) {
  const db = await getDB()
  const all = await db.getAllFromIndex('messages', 'chatKey', chatKey)
  return all
    .sort((a, b) => a.createdAt - b.createdAt)
    .slice(offset, offset + limit)
}

export async function getLatestMessage(chatKey) {
  const db = await getDB()
  const all = await db.getAllFromIndex('messages', 'chatKey', chatKey)
  if (!all.length) return null
  return all.reduce((latest, msg) => msg.createdAt > latest.createdAt ? msg : latest)
}

export async function deleteMessageLocal(id) {
  const db = await getDB()
  return db.delete('messages', id)
}

export async function clearChatMessages(chatKey) {
  const db = await getDB()
  const all = await db.getAllFromIndex('messages', 'chatKey', chatKey)
  const tx = db.transaction('messages', 'readwrite')
  await Promise.all(all.map(m => tx.store.delete(m.id)))
  return tx.done
}

function getChatKey(userId1, userId2) {
  return [userId1, userId2].sort().join(':')
}

export { getChatKey }

// ===== Outbox (offline queue) =====
export async function addToOutbox(message) {
  const db = await getDB()
  return db.put('outbox', { ...message, id: message.id || crypto.randomUUID(), createdAt: Date.now(), retries: 0 })
}

export async function getOutbox() {
  const db = await getDB()
  return db.getAll('outbox')
}

export async function removeFromOutbox(id) {
  const db = await getDB()
  return db.delete('outbox', id)
}

export async function incrementOutboxRetries(id) {
  const db = await getDB()
  const item = await db.get('outbox', id)
  if (item) {
    item.retries++
    return db.put('outbox', item)
  }
}

// ===== Drawings =====
export async function saveDrawing(imageData) {
  const db = await getDB()
  return db.add('drawings', { imageData, createdAt: Date.now(), synced: false })
}

export async function getDrawings() {
  const db = await getDB()
  const all = await db.getAll('drawings')
  return all.sort((a, b) => a.createdAt - b.createdAt)
}

export async function deleteDrawing(id) {
  const db = await getDB()
  return db.delete('drawings', id)
}

// ===== Settings =====
export async function saveSetting(key, value) {
  const db = await getDB()
  return db.put('settings', { key, value })
}

export async function getSetting(key) {
  const db = await getDB()
  const item = await db.get('settings', key)
  return item?.value
}

export async function getAllSettings() {
  const db = await getDB()
  const all = await db.getAll('settings')
  return Object.fromEntries(all.map(s => [s.key, s.value]))
}

// ===== Clear chat data (logout) - keeps drawings & settings =====
export async function clearChatData() {
  const db = await getDB()
  const stores = ['auth', 'profiles', 'contacts', 'messages', 'outbox']
  const tx = db.transaction(stores, 'readwrite')
  await Promise.all(stores.map(store => tx.objectStore(store).clear()))
  return tx.done
}

// ===== Clear All Data =====
export async function clearAllData() {
  const db = await getDB()
  const tx = db.transaction(Object.keys(STORES), 'readwrite')
  await Promise.all(Object.keys(STORES).map(store => tx.objectStore(store).clear()))
  return tx.done
}