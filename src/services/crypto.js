// End-to-end encryption (WebCrypto only, no dependencies)
//
// - Each user has an ECDH P-256 identity key pair.
// - The private key is stored on the server only after being encrypted with a key
//   derived from the user's password (PBKDF2-SHA256, 600k iterations). The server
//   (or anyone holding the API key) never sees the password or the raw private key.
// - On this device the private key is kept in IndexedDB as a NON-extractable CryptoKey.
// - Each chat uses AES-256-GCM with a key derived via ECDH from my private key and
//   the other person's public key. The chat id is bound as additional data, so a
//   ciphertext can't be replayed into another chat.

const enc = new TextEncoder()
const dec = new TextDecoder()
const subtle = crypto.subtle

const PBKDF2_ITERATIONS = 600000
const ECDH = { name: 'ECDH', namedCurve: 'P-256' }
// Separate signing identity (ECDSA P-256 / SHA-256). Every message row is signed by
// its sender, because the project API key is public and anyone could insert rows.
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' }
const ECDSA_SIGN = { name: 'ECDSA', hash: 'SHA-256' }
export const CIPHER_PREFIX = 'e1:'

// ---- base64 helpers ----
export function toB64(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf)
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(s)
}
export function fromB64(b64) {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

// ---- identity keys ----
async function passwordKey(password, saltB64) {
  const base = await subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveKey'])
  return subtle.deriveKey(
    { name: 'PBKDF2', salt: fromB64(saltB64), iterations: PBKDF2_ITERATIONS, hash: 'SHA-256' },
    base,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  )
}

async function wrapKey(pwKey, pkcs8) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const wrapped = await subtle.encrypt({ name: 'AES-GCM', iv }, pwKey, pkcs8)
  return `${toB64(iv)}.${toB64(wrapped)}`
}

async function unwrapKey(pwKey, packed) {
  const [ivB64, ctB64] = packed.split('.')
  return subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) }, pwKey, fromB64(ctB64))
}

async function newSigningKey(pwKey) {
  const pair = await subtle.generateKey(ECDSA, true, ['sign', 'verify'])
  const signPublicKey = toB64(await subtle.exportKey('spki', pair.publicKey))
  const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey)
  const encSignPrivateKey = await wrapKey(pwKey, pkcs8)
  // Re-import so the copy kept on this device is non-extractable
  const signPrivateKey = await subtle.importKey('pkcs8', pkcs8, ECDSA, false, ['sign'])
  return { server: { signPublicKey, encSignPrivateKey }, local: { signPrivateKey, signPublicKey } }
}

/** Create a new identity (encryption + signing keys). Returns what to store on the server + local CryptoKeys. */
export async function createIdentity(password) {
  const pair = await subtle.generateKey(ECDH, true, ['deriveKey'])
  const publicKey = toB64(await subtle.exportKey('spki', pair.publicKey))
  const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey)
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16)))
  const pwKey = await passwordKey(password, salt)
  const encPrivateKey = await wrapKey(pwKey, pkcs8)
  const privateKey = await subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveKey'])
  const signing = await newSigningKey(pwKey)
  return {
    server: { publicKey, encPrivateKey, keySalt: salt, ...signing.server },
    local: { privateKey, publicKey, ...signing.local },
  }
}

/** Adds a signing key to an existing identity (accounts created before signatures existed). */
export async function createSigningKey(password, keySalt) {
  return newSigningKey(await passwordKey(password, keySalt))
}

/**
 * Decrypt the server copy of the private keys with the password. Throws if the password is wrong.
 * The signing key fields are optional (older accounts); signPrivateKey is null then.
 */
export async function unlockIdentity(password, { publicKey, encPrivateKey, keySalt, signPublicKey, encSignPrivateKey }) {
  const pwKey = await passwordKey(password, keySalt)
  const pkcs8 = await unwrapKey(pwKey, encPrivateKey)
  const privateKey = await subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveKey'])
  let signPrivateKey = null
  if (signPublicKey && encSignPrivateKey) {
    signPrivateKey = await subtle.importKey('pkcs8', await unwrapKey(pwKey, encSignPrivateKey), ECDSA, false, ['sign'])
  }
  return { privateKey, publicKey, signPrivateKey, signPublicKey: signPrivateKey ? signPublicKey : null }
}

// ---- message signatures ----
// The signed bytes are a JSON array of every field that gives a message its meaning,
// so a row can't be altered, re-addressed, re-dated or moved to another chat.
function messageSigningInput(m) {
  return enc.encode(JSON.stringify([
    'oneunit-msg-v1', m.id, m.chatKey, m.senderId, m.recipientId,
    m.type, m.content, m.mediaUrl || '', Number(m.createdAt),
  ]))
}

// "Delete for everyone" wipes the content, so the sender signs a tombstone instead
function tombstoneSigningInput(m) {
  return enc.encode(JSON.stringify([
    'oneunit-del-v1', m.id, m.chatKey, m.senderId, m.recipientId, Number(m.createdAt),
  ]))
}

export async function signMessage(signPrivateKey, m, { tombstone = false } = {}) {
  const data = tombstone ? tombstoneSigningInput(m) : messageSigningInput(m)
  return toB64(await subtle.sign(ECDSA_SIGN, signPrivateKey, data))
}

const verifyKeyCache = new Map() // signPublicKey b64 -> CryptoKey

async function importVerifyKey(b64) {
  if (verifyKeyCache.has(b64)) return verifyKeyCache.get(b64)
  const key = await subtle.importKey('spki', fromB64(b64), ECDSA, false, ['verify'])
  verifyKeyCache.set(b64, key)
  return key
}

/** True only if `m.signature` is a valid signature by `signPublicKey`. Never throws. */
export async function verifyMessage(signPublicKey, m) {
  try {
    if (!signPublicKey || typeof m.signature !== 'string' || !m.signature) return false
    const data = m.deletedForEveryone ? tombstoneSigningInput(m) : messageSigningInput(m)
    return await subtle.verify(ECDSA_SIGN, await importVerifyKey(signPublicKey), fromB64(m.signature), data)
  } catch {
    return false
  }
}

// ---- chat keys ----
const chatKeyCache = new Map() // `${theirPublicKey}` -> CryptoKey

export async function deriveChatKey(myPrivateKey, theirPublicKeyB64) {
  if (chatKeyCache.has(theirPublicKeyB64)) return chatKeyCache.get(theirPublicKeyB64)
  const theirs = await subtle.importKey('spki', fromB64(theirPublicKeyB64), ECDH, false, [])
  const key = await subtle.deriveKey({ name: 'ECDH', public: theirs }, myPrivateKey, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt'])
  chatKeyCache.set(theirPublicKeyB64, key)
  return key
}

export function clearKeyCache() {
  chatKeyCache.clear()
  plainCache.clear()
  verifyKeyCache.clear()
}

// Only these types may be turned into a blob: URL. Anything else (e.g. text/html or
// image/svg+xml sent by a malicious peer) could run script in our origin when opened.
const SAFE_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif', 'image/webp', 'image/avif', 'image/heic', 'image/heif'])
const SAFE_VIDEO_TYPES = new Set(['video/mp4', 'video/webm', 'video/quicktime', 'video/3gpp', 'video/x-matroska'])
export function safeImageType(type) {
  const t = String(type || '').toLowerCase().trim()
  return SAFE_IMAGE_TYPES.has(t) ? t : 'image/jpeg'
}
export function safeVideoType(type) {
  const t = String(type || '').toLowerCase().trim()
  return SAFE_VIDEO_TYPES.has(t) ? t : 'video/mp4'
}
/** Safe blob type for a decrypted attachment of the given message kind. */
export function safeMediaType(kind, type) {
  return kind === 'video' ? safeVideoType(type) : safeImageType(type)
}

// ---- text ----
export const isEncrypted = (s) => typeof s === 'string' && s.startsWith(CIPHER_PREFIX)

export async function encryptText(key, text, chatKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(chatKey) }, key, enc.encode(text))
  return `${CIPHER_PREFIX}${toB64(iv)}.${toB64(ct)}`
}

const plainCache = new Map() // ciphertext -> plaintext (avoids re-decrypting on every poll)

export async function decryptText(key, payload, chatKey) {
  if (!isEncrypted(payload)) return payload
  if (plainCache.has(payload)) return plainCache.get(payload)
  const [ivB64, ctB64] = payload.slice(CIPHER_PREFIX.length).split('.')
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64), additionalData: enc.encode(chatKey) }, key, fromB64(ctB64))
  const text = dec.decode(pt)
  if (plainCache.size > 5000) plainCache.clear()
  plainCache.set(payload, text)
  return text
}

// ---- files (images) ----
export async function encryptFile(key, file, chatKey) {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const data = await file.arrayBuffer()
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv, additionalData: enc.encode(chatKey) }, key, data)
  const out = new Uint8Array(12 + ct.byteLength)
  out.set(iv, 0)
  out.set(new Uint8Array(ct), 12)
  return new Blob([out], { type: 'application/octet-stream' })
}

/** `kind` is the message type ('image' | 'video'); the mime type is forced into that kind's allowlist. */
export async function decryptFile(key, buffer, chatKey, mime = 'image/jpeg', kind = 'image') {
  const bytes = new Uint8Array(buffer)
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: enc.encode(chatKey) }, key, bytes.subarray(12))
  return new Blob([pt], { type: safeMediaType(kind, mime) })
}

// ---- safety number (verify keys in person) ----
export async function safetyNumber(pubA, pubB) {
  const [a, b] = [pubA, pubB].sort()
  const hash = new Uint8Array(await subtle.digest('SHA-256', enc.encode(a + '|' + b)))
  let digits = ''
  for (let i = 0; i < 6; i++) digits += String(((hash[i * 2] << 8) | hash[i * 2 + 1]) % 100000).padStart(5, '0')
  return digits.match(/.{5}/g).join(' ')
}
