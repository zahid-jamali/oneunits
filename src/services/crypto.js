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

/** Create a new identity. Returns what to store on the server + the local CryptoKey. */
export async function createIdentity(password) {
  const pair = await subtle.generateKey(ECDH, true, ['deriveKey'])
  const publicKey = toB64(await subtle.exportKey('spki', pair.publicKey))
  const pkcs8 = await subtle.exportKey('pkcs8', pair.privateKey)
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16)))
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const wrapped = await subtle.encrypt({ name: 'AES-GCM', iv }, await passwordKey(password, salt), pkcs8)
  const privateKey = await subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveKey'])
  return {
    server: { publicKey, encPrivateKey: `${toB64(iv)}.${toB64(wrapped)}`, keySalt: salt },
    local: { privateKey, publicKey },
  }
}

/** Decrypt the server copy of the private key with the password. Throws if the password is wrong. */
export async function unlockIdentity(password, { publicKey, encPrivateKey, keySalt }) {
  const [ivB64, ctB64] = encPrivateKey.split('.')
  const pkcs8 = await subtle.decrypt({ name: 'AES-GCM', iv: fromB64(ivB64) }, await passwordKey(password, keySalt), fromB64(ctB64))
  const privateKey = await subtle.importKey('pkcs8', pkcs8, ECDH, false, ['deriveKey'])
  return { privateKey, publicKey }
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

export async function decryptFile(key, buffer, chatKey, mime = 'image/jpeg') {
  const bytes = new Uint8Array(buffer)
  const pt = await subtle.decrypt({ name: 'AES-GCM', iv: bytes.subarray(0, 12), additionalData: enc.encode(chatKey) }, key, bytes.subarray(12))
  return new Blob([pt], { type: mime })
}

// ---- safety number (verify keys in person) ----
export async function safetyNumber(pubA, pubB) {
  const [a, b] = [pubA, pubB].sort()
  const hash = new Uint8Array(await subtle.digest('SHA-256', enc.encode(a + '|' + b)))
  let digits = ''
  for (let i = 0; i < 6; i++) digits += String(((hash[i * 2] << 8) | hash[i * 2 + 1]) % 100000).padStart(5, '0')
  return digits.match(/.{5}/g).join(' ')
}
