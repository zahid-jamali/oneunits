import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { api, isConfigured, isValidId, getChatKey, normalizeMessage, objectIdFromRef } from '../services/api'
import { deriveChatKey, encryptText, decryptText, encryptFile, isEncrypted, signMessage, verifyMessage } from '../services/crypto'
import { startRealtime } from '../services/realtime'
import { getAccessToken } from '../services/session'
import {
  saveProfile, getProfile as getCachedProfile, getAllProfiles,
  saveContact, getContacts as getCachedContacts, deleteContact as deleteCachedContact,
  clearChatMessages, addToOutbox, getOutbox, removeFromOutbox, incrementOutboxRetries,
  getSetting, saveSetting,
} from '../services/db'
import { useAuth } from './AuthContext'

const ChatContext = createContext(null)
// Chat list refresh: slow while realtime is live (events trigger refreshes), faster when not.
const CONTACTS_POLL_LIVE_MS = 60000
const CONTACTS_POLL_FALLBACK_MS = 20000
const POLL_TICK_MS = 5000
const MAX_OUTBOX_RETRIES = 20

const isNetworkError = (e) => !navigator.onLine || e?.status === 0

export function ChatProvider({ children }) {
  const { user, keys } = useAuth()
  const userId = user?.id
  const [contacts, setContacts] = useState([])
  const [profiles, setProfiles] = useState({})
  const [contactsError, setContactsError] = useState(null)
  const [online, setOnline] = useState(navigator.onLine)
  const [wsConnected, setWsConnected] = useState(false)
  const [realtimeDetail, setRealtimeDetail] = useState('not started') // secret-free reason, shown in Settings
  const [outboxCount, setOutboxCount] = useState(0)

  const listenersRef = useRef(new Set())
  const wsLiveRef = useRef(false)
  const profilesRef = useRef({})
  const flushingRef = useRef(false)

  // ---- Online/offline detection ----
  useEffect(() => {
    const up = () => setOnline(true)
    const down = () => setOnline(false)
    window.addEventListener('online', up)
    window.addEventListener('offline', down)
    return () => {
      window.removeEventListener('online', up)
      window.removeEventListener('offline', down)
    }
  }, [])

  // ---- Event fan-out ----
  const emit = useCallback((event, payload) => {
    listenersRef.current.forEach((cb) => {
      try { cb(event, payload) } catch (e) { console.error(e) }
    })
  }, [])

  const addListener = useCallback((cb) => {
    listenersRef.current.add(cb)
    return () => listenersRef.current.delete(cb)
  }, [])

  // ---- Profiles cache (memory -> IndexedDB -> server) ----
  const rememberProfiles = useCallback((list) => {
    const next = { ...profilesRef.current }
    list.filter(Boolean).forEach((p) => { next[p.userId] = p })
    profilesRef.current = next
    setProfiles(next)
  }, [])

  const loadProfile = useCallback(async (id, { force = false } = {}) => {
    if (!id) return null
    if (!force && profilesRef.current[id]?.publicKey) return profilesRef.current[id]
    try {
      const fresh = await api.getProfile(id)
      if (fresh) {
        await saveProfile(fresh)
        rememberProfiles([fresh])
        return fresh
      }
    } catch {
      const cached = await getCachedProfile(id)
      if (cached) {
        rememberProfiles([cached])
        return cached
      }
    }
    return profilesRef.current[id] || null
  }, [rememberProfiles])

  // ---- Per-chat encryption key, with key pinning (trust on first use) ----
  // Returns { key } or { error, keyChanged }.
  const getChatCrypto = useCallback(async (otherId) => {
    if (!keys?.privateKey) return { error: 'Encryption keys not loaded. Please sign in again.' }
    const profile = await loadProfile(otherId)
    if (!profile?.publicKey || !profile.signPublicKey) {
      return { error: "This user hasn't set up encryption yet (they need to sign in once on the new version)." }
    }
    // Pin both the encryption and the signing key (trust on first use)
    const fingerprint = `${profile.publicKey}|${profile.signPublicKey}`
    const pinned = await getSetting(`pin:${otherId}`)
    if (!pinned || pinned === profile.publicKey) {
      // First contact, or a pin from before signing keys existed: (re)pin both keys
      await saveSetting(`pin:${otherId}`, fingerprint)
    } else if (pinned !== fingerprint) {
      return { error: "This contact's security key changed. Verify with them before continuing.", keyChanged: true }
    }
    return { key: await deriveChatKey(keys.privateKey, profile.publicKey), signPublicKey: profile.signPublicKey }
  }, [keys, loadProfile])

  const trustNewKey = useCallback(async (otherId) => {
    const profile = await loadProfile(otherId, { force: true })
    if (profile?.publicKey && profile.signPublicKey) {
      await saveSetting(`pin:${otherId}`, `${profile.publicKey}|${profile.signPublicKey}`)
    }
  }, [loadProfile])

  /**
   * Verifies and decrypts message rows for display. Never throws.
   * A row is silently dropped unless it belongs to this chat (me <-> otherId) and carries
   * a valid signature by its sender's pinned signing key.
   */
  const decryptMessages = useCallback(async (otherId, list) => {
    const chatKey = getChatKey(userId, otherId)
    const { key, signPublicKey } = await getChatCrypto(otherId)
    if (!key) return [] // nothing can be verified: the chat shows the key/setup banner instead
    const signerFor = (m) => (m.senderId === userId ? keys?.signPublicKey : signPublicKey)
    const checked = await Promise.all(list.map(async (m) => {
      if (!m || m.chatKey !== chatKey || !m.createdAt) return null
      const ours = (m.senderId === userId && m.recipientId === otherId) || (m.senderId === otherId && m.recipientId === userId)
      if (!ours) return null
      if (!(await verifyMessage(signerFor(m), m))) return null
      if (m.deletedForEveryone) return { ...m, text: '' }
      if (!isEncrypted(m.content)) return null // every genuine message is encrypted
      try {
        return { ...m, text: await decryptText(key, m.content, chatKey) }
      } catch {
        return { ...m, text: '', decryptError: "Can't decrypt this message" }
      }
    }))
    return checked.filter(Boolean)
  }, [userId, keys, getChatCrypto])

  // ---- Contacts ----
  const decryptPreviews = useCallback(async (list) => Promise.all(list.map(async (c) => {
    // Genuine previews are always encrypted; never show plain text someone wrote into the row
    if (!isEncrypted(c.lastMessage)) return { ...c, lastMessage: '' }
    try {
      const { key } = await getChatCrypto(c.contactUserId)
      if (!key) return { ...c, lastMessage: '🔒 Encrypted message' }
      return { ...c, lastMessage: await decryptText(key, c.lastMessage, getChatKey(userId, c.contactUserId)) }
    } catch {
      return { ...c, lastMessage: '🔒 Encrypted message' }
    }
  })), [getChatCrypto, userId])

  const refreshContacts = useCallback(async () => {
    if (!userId || document.hidden) return
    try {
      const list = await api.getContacts(userId)
      setContactsError(null)
      list.forEach((c) => saveContact(c).catch(() => {})) // previews stay encrypted at rest
      await Promise.all(list.map((c) => loadProfile(c.contactUserId)))
      setContacts(await decryptPreviews(list))
    } catch (e) {
      setContactsError(isNetworkError(e) ? null : e.message)
      const cached = await getCachedContacts(userId).catch(() => [])
      if (cached.length) {
        const sorted = [...cached].sort((a, b) => (b.lastMessageAt || 0) - (a.lastMessageAt || 0))
        setContacts(await decryptPreviews(sorted))
      }
    }
  }, [userId, loadProfile, decryptPreviews])

  // ---- Sending (online or queued in the IndexedDB outbox) ----
  // Realtime notifications carry ONLY a message id. The recipient fetches the row
  // itself and verifies it; no ciphertext or metadata goes over the broadcast.
  const notify = useCallback((recipientId, event, messageId) => {
    if (!isValidId(recipientId) || !isValidId(messageId)) return
    api.broadcast(`user:${recipientId}`, event, { messageId }).catch(() => {})
  }, [])

  /** Tells the other side that a message changed (read receipt, deletion). */
  const notifyUpdate = useCallback((recipientId, messageId) => notify(recipientId, 'message:update', messageId), [notify])

  const deliver = useCallback(async (row, preview) => {
    const saved = await api.sendMessageRow(row)
    await Promise.all([
      api.touchContact(row.sender_id, row.recipient_id, preview),
      api.touchContact(row.recipient_id, row.sender_id, preview),
    ])
    notify(row.recipient_id, 'message:new', row.id)
    return saved
  }, [notify])

  const refreshOutboxCount = useCallback(async () => {
    const items = await getOutbox().catch(() => [])
    setOutboxCount(items.filter((i) => i.row?.sender_id === userId).length)
  }, [userId])

  const flushOutbox = useCallback(async () => {
    if (!userId || flushingRef.current || !navigator.onLine) return
    flushingRef.current = true
    try {
      const items = (await getOutbox()).filter((i) => i.row?.sender_id === userId).sort((a, b) => a.createdAt - b.createdAt)
      for (const item of items) {
        if (item.retries >= MAX_OUTBOX_RETRIES) continue
        try {
          const saved = await deliver(item.row, item.preview)
          await removeFromOutbox(item.id)
          emit('outbox-sent', { chatKey: item.chatKey, message: saved })
        } catch (e) {
          await incrementOutboxRetries(item.id)
          if (isNetworkError(e)) break
        }
      }
    } finally {
      flushingRef.current = false
      refreshOutboxCount()
    }
  }, [userId, deliver, emit, refreshOutboxCount])

  /**
   * Encrypts and sends a message. `draft` is { text } or { file }.
   * Returns { message, queued } or throws.
   */
  const sendMessage = useCallback(async (otherId, draft, id = crypto.randomUUID()) => {
    const chatKey = getChatKey(userId, otherId)
    const { key, error } = await getChatCrypto(otherId)
    if (!key) throw new Error(error)
    if (!keys?.signPrivateKey) throw new Error('Signing key not loaded. Please sign in again.')

    let msg
    let previewText
    const base = { id, chatKey, senderId: userId, recipientId: otherId, createdAt: Date.now() }
    if (draft.file) {
      // Encrypted before upload; the storage only ever sees ciphertext. The real mime
      // type travels inside the encrypted content.
      const kind = draft.file.type?.startsWith('video/') ? 'video' : 'image'
      const blob = await encryptFile(key, draft.file, chatKey)
      const mediaUrl = await api.uploadFile(blob, `chat/${chatKey.replace(':', '_')}`, `${kind}.bin`)
      msg = { ...base, type: kind, mediaUrl, content: await encryptText(key, draft.file.type || (kind === 'video' ? 'video/mp4' : 'image/jpeg'), chatKey) }
      previewText = kind === 'video' ? '🎥 Video' : '📷 Photo'
    } else {
      msg = { ...base, type: 'text', mediaUrl: null, content: await encryptText(key, draft.text, chatKey) }
      previewText = draft.text
    }
    // Signed over ciphertext + ids + timestamp; the recipient drops anything that fails
    const row = api.buildMessageRow({ ...msg, signature: await signMessage(keys.signPrivateKey, msg) })
    const preview = await encryptText(key, previewText.slice(0, 80), chatKey)

    try {
      const saved = await deliver(row, preview)
      refreshContacts()
      return { message: saved, queued: false }
    } catch (e) {
      if (!isNetworkError(e) || draft.file) throw e
      await addToOutbox({ id, chatKey, row, preview })
      refreshOutboxCount()
      return { message: normalizeMessage(row), queued: true }
    }
  }, [userId, keys, getChatCrypto, deliver, refreshContacts, refreshOutboxCount])

  /** Deletes one of MY messages for both sides. The tombstone is signed so it can be verified. */
  const deleteForEveryone = useCallback(async (message) => {
    if (message.senderId !== userId || !keys?.signPrivateKey) throw new Error('You can only delete your own messages')
    const signature = await signMessage(keys.signPrivateKey, message, { tombstone: true })
    await api.deleteMessageForEveryone(message.id, signature)
    notifyUpdate(message.recipientId, message.id)
    // Also remove the encrypted file from storage (best effort)
    const objectId = objectIdFromRef(message.mediaUrl)
    if (objectId) api.deleteObject(objectId).catch(() => {})
  }, [userId, keys, notifyUpdate])

  // ---- Session lifecycle: polling, realtime, outbox ----
  useEffect(() => {
    if (!userId || !isConfigured) {
      setContacts([])
      profilesRef.current = {}
      setProfiles({})
      return
    }

    let stopped = false

    getAllProfiles().then(rememberProfiles).catch(() => {})
    refreshContacts()
    flushOutbox()
    let lastPoll = Date.now()
    const poll = setInterval(() => {
      const every = wsLiveRef.current ? CONTACTS_POLL_LIVE_MS : CONTACTS_POLL_FALLBACK_MS
      if (Date.now() - lastPoll < every) return
      lastPoll = Date.now()
      refreshContacts()
      flushOutbox()
    }, POLL_TICK_MS)
    const onOnline = () => { flushOutbox(); refreshContacts() }
    const onVisible = () => { if (!document.hidden) refreshContacts() }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)

    // Realtime events on our own user:<id> channel carry only a message id. The row is
    // fetched and must involve us; its signature is verified before it is displayed.
    const handleEvent = async ({ event, payload }) => {
      const messageId = payload?.messageId
      if ((event !== 'message:new' && event !== 'message:update') || !isValidId(messageId)) return
      let msg
      try { msg = await api.getMessage(messageId) } catch { return }
      if (stopped || !msg || (msg.recipientId !== userId && msg.senderId !== userId)) return
      if (event === 'message:new') {
        if (msg.recipientId !== userId) return
        refreshContacts()
        emit('message', msg)
      } else {
        emit('update', { chatKey: msg.chatKey })
      }
    }
    const stopRealtime = startRealtime({
      userId,
      getToken: getAccessToken,
      fallbackToken: import.meta.env.VITE_ZINPREX_API_KEY,
      onEvent: handleEvent,
      onStatus: (connected, detail) => {
        wsLiveRef.current = connected
        setWsConnected(connected)
        setRealtimeDetail(detail)
      },
    })

    return () => {
      stopped = true
      clearInterval(poll)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
      stopRealtime()
    }
  }, [userId, refreshContacts, rememberProfiles, emit, flushOutbox])

  // ---- Other actions ----
  const findUserByEmail = useCallback(async (email) => {
    const clean = email.trim().toLowerCase()
    if (clean === user?.email?.toLowerCase()) return { success: false, error: "That's your own email" }
    try {
      const profile = await api.findProfileByEmail(clean)
      if (!profile) return { success: false, error: 'No user found with that email' }
      const { blockedMe } = await api.isBlockedEitherWay(userId, profile.userId)
      if (blockedMe) return { success: false, error: 'No user found with that email' }
      await saveProfile(profile)
      rememberProfiles([profile])
      return { success: true, user: profile }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [user, userId, rememberProfiles])

  const blockUser = useCallback(async (otherId) => {
    try {
      await api.blockUser(userId, otherId)
      await api.deleteContact(userId, otherId).catch(() => {})
      await deleteCachedContact(otherId).catch(() => {})
      await refreshContacts()
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [userId, refreshContacts])

  const unblockUser = useCallback(async (otherId) => {
    try {
      await api.unblockUser(userId, otherId)
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [userId])

  const clearChat = useCallback(async (otherId) => {
    try {
      const chatKey = getChatKey(userId, otherId)
      const msgs = await api.getMessages(chatKey, 500)
      await Promise.all(
        msgs
          .filter((m) => !(m.senderId === userId ? m.deletedForSender : m.deletedForRecipient))
          .map((m) => api.deleteMessageForMe(m, userId))
      )
      await clearChatMessages(chatKey).catch(() => {})
      emit('cleared', { chatKey })
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [userId, emit])

  const deleteChatForMe = useCallback(async (otherId) => {
    const res = await clearChat(otherId)
    if (!res.success) return res
    try {
      await api.deleteContact(userId, otherId)
      await deleteCachedContact(otherId).catch(() => {})
      await refreshContacts()
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [userId, clearChat, refreshContacts])

  // Avatars are intentionally public (not encrypted) so they can be shown to anyone
  const uploadAvatar = useCallback(async (file) => {
    try {
      const url = await api.uploadFile(file, `avatars/${userId}`)
      return { success: true, url }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [userId])

  const value = useMemo(() => ({
    contacts, contactsError, profiles, online, wsConnected, realtimeDetail, outboxCount,
    refreshContacts, loadProfile, findUserByEmail, sendMessage, flushOutbox, notifyUpdate, deleteForEveryone,
    getChatCrypto, trustNewKey, decryptMessages,
    blockUser, unblockUser, clearChat, deleteChatForMe, uploadAvatar, addListener,
  }), [contacts, contactsError, profiles, online, wsConnected, realtimeDetail, outboxCount, refreshContacts, loadProfile,
    findUserByEmail, sendMessage, flushOutbox, notifyUpdate, deleteForEveryone, getChatCrypto, trustNewKey, decryptMessages,
    blockUser, unblockUser, clearChat, deleteChatForMe, uploadAvatar, addListener])

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>
}

export function useChat() {
  const context = useContext(ChatContext)
  if (!context) throw new Error('useChat must be used within ChatProvider')
  return context
}
