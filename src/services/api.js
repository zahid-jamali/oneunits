// Zinprex API Client - native fetch wrapper
// Data API calls authenticate with the project API key (x-api-key), read from the
// build env. Use a key with ONLY data:read + data:write scopes: it ships in the bundle.
// Never log the key or any token.
const BASE_URL = (import.meta.env.VITE_ZINPREX_BASE_URL || 'https://api.zinprex.com/v1').replace(/\/$/, '')
const API_KEY = import.meta.env.VITE_ZINPREX_API_KEY
const DATABASE_ID = import.meta.env.VITE_ZINPREX_DATABASE_ID
const PROJECT_ID = import.meta.env.VITE_ZINPREX_PROJECT_ID
const BUCKET_ID = import.meta.env.VITE_ZINPREX_STORAGE_BUCKET_ID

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

// ===== Untrusted-input helpers =====
// Every row and realtime event is treated as hostile (the API key is public), so
// values are type-checked and length-limited before they reach the UI. React escapes
// text, and nothing here is ever rendered as HTML.
const str = (v, max = 500) => (typeof v === 'string' ? v.slice(0, max) : '')
const keyStr = (v) => (typeof v === 'string' && /^[A-Za-z0-9+/=]{40,400}$/.test(v) ? v : null)
const httpsUrl = (v) => {
  if (typeof v !== 'string' || v.length > 2048) return ''
  try { return new URL(v).protocol === 'https:' ? v : '' } catch { return '' }
}
export const isValidId = (v) => typeof v === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(v)

// Files live in a PRIVATE bucket, so rows store a reference to the storage object
// ("zxobj:<objectId>") and the app asks for a short-lived download link when showing it.
// Older rows may still hold a plain https URL.
export const OBJECT_REF_PREFIX = 'zxobj:'
const OBJECT_REF_RE = /^zxobj:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const objectIdFromRef = (ref) => (typeof ref === 'string' && OBJECT_REF_RE.test(ref) ? ref.slice(OBJECT_REF_PREFIX.length) : null)
const mediaRef = (v) => (objectIdFromRef(v) ? v : httpsUrl(v))
const MESSAGE_TYPES = new Set(['text', 'image', 'video'])
const downloadUrlCache = new Map() // objectId -> { url, until }

export function normalizeProfile(row) {
  if (!row || !isValidId(row.id)) return null
  const email = str(row.email, 254)
  return {
    userId: row.id,
    email,
    displayName: str(row.display_name, 60).trim() || email || 'Unknown',
    bio: str(row.bio, 300),
    avatarUrl: mediaRef(row.avatar_url),
    publicKey: keyStr(row.public_key),
    signPublicKey: keyStr(row.sign_public_key),
  }
}

export function normalizeMessage(row) {
  if (!row || !isValidId(row.id) || !isValidId(row.sender_id) || !isValidId(row.recipient_id)) return null
  return {
    id: row.id,
    chatKey: getChatKey(row.sender_id, row.recipient_id),
    senderId: row.sender_id,
    recipientId: row.recipient_id,
    content: str(row.content, 200000),
    type: MESSAGE_TYPES.has(row.type) ? row.type : 'text',
    mediaUrl: mediaRef(row.media_url) || null,
    createdAt: toMs(row.created_at),
    readAt: toMs(row.read_at),
    signature: str(row.signature, 200),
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
    return 'Database needs an update: run "npm run db:migrate -- --apply" (see README).'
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

  refreshSession(refreshToken) {
    return this.request(`${DB}/auth/refresh`, {
      method: 'POST',
      body: JSON.stringify({ refreshToken }),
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
      sign_public_key: identity.signPublicKey,
      enc_sign_private_key: identity.encSignPrivateKey,
    }
    return this.insertRow('profiles', row).then(() => row)
  }

  setIdentity(userId, identity) {
    return this.updateRow('profiles', userId, {
      public_key: identity.publicKey,
      enc_private_key: identity.encPrivateKey,
      key_salt: identity.keySalt,
      sign_public_key: identity.signPublicKey,
      enc_sign_private_key: identity.encSignPrivateKey,
      updated_at: new Date().toISOString(),
    })
  }

  setSigningKey(userId, { signPublicKey, encSignPrivateKey }) {
    return this.updateRow('profiles', userId, {
      sign_public_key: signPublicKey,
      enc_sign_private_key: encSignPrivateKey,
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
    return rows.filter((r) => isValidId(r.contact_user_id)).map((r) => ({
      contactUserId: r.contact_user_id,
      lastMessageAt: toMs(r.last_message_at),
      lastMessage: str(r.last_message, 1000),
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
    return rows.map(normalizeMessage).filter(Boolean).reverse()
  }

  async getMessage(id) {
    if (!isValidId(id)) return null
    return normalizeMessage(await this.findRow('messages', id))
  }

  /** `createdAt` (ms) is chosen by the sender and covered by the signature. */
  buildMessageRow({ id, senderId, recipientId, content, type = 'text', mediaUrl = null, createdAt, signature }) {
    return {
      id,
      chat_key: getChatKey(senderId, recipientId),
      sender_id: senderId,
      recipient_id: recipientId,
      content,
      type,
      media_url: mediaUrl,
      created_at: new Date(createdAt).toISOString(),
      signature,
    }
  }

  async sendMessageRow(row) {
    await this.insertRow('messages', row)
    return normalizeMessage(row)
  }

  markRead(messageId) {
    return this.updateRow('messages', messageId, { read_at: new Date().toISOString() })
  }

  deleteMessageForMe(message, userId) {
    const field = message.senderId === userId ? 'deleted_for_sender' : 'deleted_for_recipient'
    return this.updateRow('messages', message.id, { [field]: true })
  }

  /** `signature` is the sender's tombstone signature (see crypto.signMessage). */
  deleteMessageForEveryone(messageId, signature) {
    return this.updateRow('messages', messageId, { deleted_for_everyone: true, content: '', media_url: null, signature })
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
    return rows.map((r) => r.blocked_id).filter(isValidId)
  }

  async isBlockedEitherWay(a, b) {
    const [x, y] = await Promise.all([this.findRow('blocks', `${a}__${b}`), this.findRow('blocks', `${b}__${a}`)])
    return { iBlocked: !!x, blockedMe: !!y }
  }

  // ===== STORAGE =====
  // Zinprex storage (verified against the live API):
  //   POST {objects}/upload-url {objectKey, contentType, sizeBytes}
  //        -> {objectId, objectKey, uploadUrl, method, headers, expiresInSeconds}
  //   PUT  uploadUrl (direct to Cloudflare R2) with the returned headers
  //   POST {objects}/{objectId}/complete            -> {object: {status: 'ready', ...}}
  //   GET  {objects}/{objectId}/download-url        -> {downloadUrl, expiresInSeconds}
  //   DELETE {objects}/{objectId}                    -> 204
  // The direct PUT/GET to R2 needs CORS on the storage side for browser use.
  storagePath(suffix = '') {
    if (!PROJECT_ID || !BUCKET_ID) throw new ApiError('Storage is not configured', 0)
    return `/projects/${PROJECT_ID}/storage/buckets/${encodeURIComponent(BUCKET_ID)}/objects${suffix}`
  }

  /** Uploads a Blob and returns a reference ("zxobj:<objectId>") to store in a row. */
  async uploadFile(file, folder, name = file.name || 'file') {
    const safeName = String(name).replace(/[^a-zA-Z0-9._-]/g, '_').slice(0, 80)
    const objectKey = `${folder}/${Date.now()}-${crypto.randomUUID().slice(0, 8)}-${safeName}`
    const contentType = file.type || 'application/octet-stream'
    if (!file.size) throw new ApiError('The file is empty', 0)
    const up = await this.request(this.storagePath('/upload-url'), {
      method: 'POST',
      body: JSON.stringify({ objectKey, contentType, sizeBytes: file.size }),
    })
    if (!up?.uploadUrl || !up?.objectId) throw new ApiError('Upload could not be started', 0)
    let res
    try {
      res = await fetch(up.uploadUrl, {
        method: up.method || 'PUT',
        headers: { 'Content-Type': contentType, ...(up.headers || {}) },
        body: file,
      })
    } catch {
      // Network failure or the storage host refusing the browser (missing CORS)
      throw new ApiError('Upload blocked: storage did not accept the file from this app', 0)
    }
    if (!res.ok) throw new ApiError(`Upload failed (${res.status})`, res.status)
    await this.request(this.storagePath(`/${up.objectId}/complete`), { method: 'POST', body: '{}' })
    return `${OBJECT_REF_PREFIX}${up.objectId}`
  }

  /** Short-lived link for a stored object (cached until shortly before it expires). */
  async getDownloadUrl(objectId) {
    const hit = downloadUrlCache.get(objectId)
    if (hit && hit.until > Date.now()) return hit.url
    const res = await this.request(this.storagePath(`/${encodeURIComponent(objectId)}/download-url`))
    const url = httpsUrl(res?.downloadUrl)
    if (!url) throw new ApiError('No download link for this file', 0)
    const ttl = Math.max(60, Number(res.expiresInSeconds) || 300) * 1000
    downloadUrlCache.set(objectId, { url, until: Date.now() + ttl - 30000 })
    return url
  }

  /** Resolves a stored reference (zxobj:… or a legacy https URL) to a URL the browser can load. */
  async resolveMedia(ref) {
    const id = objectIdFromRef(ref)
    return id ? this.getDownloadUrl(id) : httpsUrl(ref) || null
  }

  deleteObject(objectId) {
    return this.request(this.storagePath(`/${encodeURIComponent(objectId)}`), { method: 'DELETE' })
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
