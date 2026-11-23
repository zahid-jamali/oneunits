// Zinprex API Client - native fetch wrapper
// Data API calls authenticate with the project API key (x-api-key).
const BASE_URL = (import.meta.env.VITE_ZINPREX_BASE_URL || 'https://api.zinprex.com/v1').replace(/\/$/, '')
const API_KEY = import.meta.env.VITE_ZINPREX_API_KEY
const DATABASE_ID = import.meta.env.VITE_ZINPREX_DATABASE_ID
const PROJECT_ID = import.meta.env.VITE_ZINPREX_PROJECT_ID
const BUCKET_ID = import.meta.env.VITE_ZINPREX_STORAGE_BUCKET_ID
export const WS_URL = import.meta.env.VITE_ZINPREX_WS_URL || 'wss://api.zinprex.com/realtime'

export const isConfigured = Boolean(API_KEY && DATABASE_ID)

const DB = `/databases/${DATABASE_ID}`
const TABLES = new Set(['profiles', 'contacts', 'messages', 'blocks'])

export class ApiError extends Error {
  constructor(message, status, data) {
    super(message)
    this.status = status
    this.data = data
  }
}

// ===== Normalizers (server snake_case -> app camelCase) =====
const toMs = (v) => (v ? new Date(v).getTime() : null)

export function getChatKey(a, b) {
  return [a, b].sort().join(':')
}

export function normalizeProfile(row) {
  if (!row) return null
  return {
    userId: row.id,
    email: row.email || '',
    displayName: row.display_name || row.email || 'Unknown',
    bio: row.bio || '',
    avatarUrl: row.avatar_url || '',
    publicKey: row.public_key || null,
  }
}

export function normalizeMessage(row) {
  if (!row) return null
  // Already normalized (e.g. coming from realtime payload we built)
  if (row.senderId) return row
  return {
    id: row.id,
    chatKey: row.chat_key || getChatKey(row.sender_id, row.recipient_id),
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    content: row.content || '',
    type: row.type || 'text',
    mediaUrl: row.media_url || null,
    createdAt: toMs(row.created_at) || Date.now(),
    readAt: toMs(row.read_at),
    deletedForSender: !!row.deleted_for_sender,
    deletedForRecipient: !!row.deleted_for_recipient,
    deletedForEveryone: !!row.deleted_for_everyone,
  }
}

function errorMessage(data, status) {
  const m = data?.message || ''
  if (/table not found|relation .* does not exist/i.test(m)) {
    return 'Backend tables are missing. Create them in the Zinprex console using db/schema.sql.'
  }
  if (/column .*(does not exist|not found)|unknown column/i.test(m)) {
    return 'Database needs an update: run db/migrations/002_e2ee.sql in the Zinprex console.'
  }
  return data?.message || data?.error || `Request failed (${status})`
}

class ZinprexAPI {
  async request(endpoint, options = {}) {
    if (!isConfigured) throw new ApiError('App is not configured: check your .env file', 0)

    let res
    try {
      res = await fetch(`${BASE_URL}${endpoint}`, {
        ...options,
        headers: {
          'x-api-key': API_KEY,
          'Content-Type': 'application/json',
          ...options.headers,
        },
      })
    } catch (e) {
      throw new ApiError('Network error: you appear to be offline', 0)
    }

    const data = await res.json().catch(() => ({}))
    if (!res.ok || data?.status === 'error') {
      throw new ApiError(errorMessage(data, res.status), res.status, data)
    }
    return data
  }

  // ---- Reads ----
  // NOTE: Zinprex's GET /rows endpoint ignores filter_* params (it returns the whole
  // table), so every read goes through the read-only SQL endpoint with bound parameters.
  async select(sql, params = []) {
    const res = await this.request(`${DB}/query`, { method: 'POST', body: JSON.stringify({ sql, params }) })
    return res.data || res.rows || []
  }

  async findRow(table, id) {
    if (!TABLES.has(table)) throw new ApiError(`Unknown table ${table}`, 0)
    const rows = await this.select(`SELECT * FROM ${table} WHERE id = $1 LIMIT 1`, [id])
    return rows[0] || null
  }

  // ---- Writes (row API, always addressed by primary key) ----

  insertRow(table, data) {
    return this.request(`${DB}/tables/${table}/rows`, { method: 'POST', body: JSON.stringify(data) })
  }

  updateRow(table, id, data) {
    return this.request(`${DB}/tables/${table}/rows/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(data),
    })
  }

  deleteRow(table, id) {
    return this.request(`${DB}/tables/${table}/rows/${encodeURIComponent(id)}`, { method: 'DELETE' })
  }

  async upsertRow(table, id, data) {
    const existing = await this.findRow(table, id)
    if (existing) return this.updateRow(table, id, data)
    return this.insertRow(table, { id, ...data })
  }

  // ===== AUTH =====
  signup(email, password, metadata = {}) {
    return this.request(`${DB}/auth/signup`, {
      method: 'POST',
      body: JSON.stringify({ email, password, metadata }),
    })
  }

  login(email, password) {
    return this.request(`${DB}/auth/login`, {
      method: 'POST',
      body: JSON.stringify({ email, password }),
    })
  }

  verifyOtp(email, otp) {
    return this.request(`${DB}/auth/verify-otp`, {
      method: 'POST',
      body: JSON.stringify({ email, otp }),
    })
  }

  forgotPassword(email) {
    return this.request(`${DB}/auth/forgot-password`, {
      method: 'POST',
      body: JSON.stringify({ email }),
    })
  }

  resetPassword(email, otp, password) {
    return this.request(`${DB}/auth/reset-password`, {
      method: 'POST',
      body: JSON.stringify({ email, otp, password }),
    })
  }

  // ===== PROFILES =====
  async getProfile(userId) {
    return normalizeProfile(await this.findRow('profiles', userId))
  }

  /** Returns the raw profile row (including the encrypted key fields) or null. */
  getProfileRow(userId) {
    return this.findRow('profiles', userId)
  }

  createProfile(user, displayName, identity) {
    const row = {
      id: user.id,
      email: (user.email || '').toLowerCase(),
      display_name: displayName || user.metadata?.displayName || user.email,
      bio: '',
      avatar_url: '',
      public_key: identity.publicKey,
      enc_private_key: identity.encPrivateKey,
      key_salt: identity.keySalt,
    }
    return this.insertRow('profiles', row).then(() => row)
  }

  setIdentity(userId, identity) {
    return this.updateRow('profiles', userId, {
      public_key: identity.publicKey,
      enc_private_key: identity.encPrivateKey,
      key_salt: identity.keySalt,
      updated_at: new Date().toISOString(),
    })
  }

  updateProfile(userId, { displayName, bio, avatarUrl }) {
    return this.updateRow('profiles', userId, {
      display_name: displayName,
      bio,
      avatar_url: avatarUrl,
      updated_at: new Date().toISOString(),
    })
  }

  async findProfileByEmail(email) {
    const rows = await this.select('SELECT * FROM profiles WHERE lower(email) = $1 LIMIT 1', [email.trim().toLowerCase()])
    return normalizeProfile(rows[0])
  }

  // ===== CONTACTS =====
  async getContacts(userId) {
    const rows = await this.select(
      'SELECT contact_user_id, last_message_at, last_message FROM contacts WHERE user_id = $1 ORDER BY last_message_at DESC NULLS LAST LIMIT 200',
      [userId]
    )
    return rows.map((r) => ({
      contactUserId: r.contact_user_id,
      lastMessageAt: toMs(r.last_message_at),
      lastMessage: r.last_message || '',
    }))
  }

  touchContact(userId, contactUserId, lastMessage = '') {
    return this.upsertRow('contacts', `${userId}__${contactUserId}`, {
      user_id: userId,
      contact_user_id: contactUserId,
      last_message_at: new Date().toISOString(),
      last_message: lastMessage.slice(0, 120),
    })
  }

  async deleteContact(userId, contactUserId) {
    const id = `${userId}__${contactUserId}`
    if (await this.findRow('contacts', id)) await this.deleteRow('contacts', id)
  }

  // ===== MESSAGES =====
  async getMessages(chatKey, limit = 200) {
    const rows = await this.select(
      'SELECT * FROM messages WHERE chat_key = $1 ORDER BY created_at DESC LIMIT $2',
      [chatKey, limit]
    )
    return rows.map(normalizeMessage).reverse()
  }

  buildMessageRow({ id, senderId, recipientId, content, type = 'text', mediaUrl = null }) {
    return {
      id,
      chat_key: getChatKey(senderId, recipientId),
      sender_id: senderId,
      recipient_id: recipientId,
      content,
      type,
      media_url: mediaUrl,
    }
  }

  async sendMessageRow(row) {
    const res = await this.insertRow('messages', row)
    const saved = res?.data && !Array.isArray(res.data) ? res.data : res?.row || row
    return normalizeMessage({ ...row, ...saved, created_at: saved.created_at || new Date().toISOString() })
  }

  markRead(messageId) {
    return this.updateRow('messages', messageId, { read_at: new Date().toISOString() })
  }

  deleteMessageForMe(message, userId) {
    const field = message.senderId === userId ? 'deleted_for_sender' : 'deleted_for_recipient'
    return this.updateRow('messages', message.id, { [field]: true })
  }

  deleteMessageForEveryone(messageId) {
    return this.updateRow('messages', messageId, { deleted_for_everyone: true, content: '', media_url: null })
  }

  // ===== BLOCKS =====
  blockUser(blockerId, blockedId) {
    return this.upsertRow('blocks', `${blockerId}__${blockedId}`, { blocker_id: blockerId, blocked_id: blockedId })
  }

  unblockUser(blockerId, blockedId) {
    return this.deleteRow('blocks', `${blockerId}__${blockedId}`)
  }

  async getBlockedUsers(userId) {
    const rows = await this.select('SELECT blocked_id FROM blocks WHERE blocker_id = $1 LIMIT 500', [userId])
    return rows.map((r) => r.blocked_id)
  }

  async isBlockedEitherWay(a, b) {
    const [x, y] = await Promise.all([this.findRow('blocks', `${a}__${b}`), this.findRow('blocks', `${b}__${a}`)])
    return { iBlocked: !!x, blockedMe: !!y }
  }

  // ===== STORAGE =====
  async uploadFile(file, folder, name = file.name || 'file') {
    if (!PROJECT_ID || !BUCKET_ID) throw new ApiError('Storage is not configured', 0)
    const safeName = name.replace(/[^a-zA-Z0-9._-]/g, '_')
    const filePath = `${folder}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`
    const contentType = file.type || 'application/octet-stream'
    const { uploadUrl, publicUrl } = await this.request(
      `/projects/${PROJECT_ID}/storage/buckets/${BUCKET_ID}/objects/presigned-upload`,
      { method: 'POST', body: JSON.stringify({ filePath, contentType, expiresInSeconds: 300 }) }
    )
    const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Type': contentType }, body: file })
    if (!res.ok) throw new ApiError('Upload failed', res.status)
    return publicUrl
  }

  // ===== REALTIME BROADCAST =====
  broadcast(channel, event, payload) {
    return this.request(`${DB}/realtime/broadcast`, {
      method: 'POST',
      body: JSON.stringify({ channel, event, payload }),
    })
  }
}

export const api = new ZinprexAPI()
