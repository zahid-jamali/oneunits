import { createContext, useContext, useState, useEffect, useCallback, useRef, useMemo } from 'react'
import { api, WS_URL, isConfigured, getChatKey, normalizeMessage } from '../services/api'
import { deriveChatKey, encryptText, decryptText, encryptFile, isEncrypted } from '../services/crypto'
import {
  saveProfile, getProfile as getCachedProfile, getAllProfiles,
  saveContact, getContacts as getCachedContacts, deleteContact as deleteCachedContact,
  clearChatMessages, addToOutbox, getOutbox, removeFromOutbox, incrementOutboxRetries,
  getSetting, saveSetting,
} from '../services/db'
import { useAuth } from './AuthContext'

const ChatContext = createContext(null)
const CONTACTS_POLL_MS = 10000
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
  const [outboxCount, setOutboxCount] = useState(0)

  const wsRef = useRef(null)
  const reconnectRef = useRef(null)
  const listenersRef = useRef(new Set())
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
    if (!profile?.publicKey) return { error: "This user hasn't set up encryption yet (they need to sign in once on the new version)." }
    const pinned = await getSetting(`pin:${otherId}`)
    if (!pinned) {
      await saveSetting(`pin:${otherId}`, profile.publicKey)
    } else if (pinned !== profile.publicKey) {
      return { error: "This contact's security key changed. Verify with them before continuing.", keyChanged: true }
    }
    return { key: await deriveChatKey(keys.privateKey, profile.publicKey) }
  }, [keys, loadProfile])

  const trustNewKey = useCallback(async (otherId) => {
    const profile = await loadProfile(otherId, { force: true })
    if (profile?.publicKey) await saveSetting(`pin:${otherId}`, profile.publicKey)
  }, [loadProfile])

  /** Decrypts message rows for display. Never throws; failures are flagged per message. */
  const decryptMessages = useCallback(async (otherId, list) => {
    const chatKey = getChatKey(userId, otherId)
    const { key, error } = await getChatCrypto(otherId)
    return Promise.all(list.map(async (m) => {
      if (m.deletedForEveryone) return { ...m, text: '' }
      if (!isEncrypted(m.content)) return { ...m, text: m.content, unencrypted: !!m.content }
      if (!key) return { ...m, text: '', decryptError: error }
      try {
        return { ...m, text: await decryptText(key, m.content, chatKey) }
      } catch {
        return { ...m, text: '', decryptError: "Can't decrypt this message" }
      }
    }))
  }, [userId, getChatCrypto])

  // ---- Contacts ----
  const decryptPreviews = useCallback(async (list) => Promise.all(list.map(async (c) => {
    if (!isEncrypted(c.lastMessage)) return c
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
  const notify = useCallback((recipientId, event, payload) => {
    api.broadcast(`user:${recipientId}`, event, payload).catch(() => {})
  }, [])

  const deliver = useCallback(async (row, preview) => {
    const saved = await api.sendMessageRow(row)
    await Promise.all([
      api.touchContact(row.sender_id, row.recipient_id, preview),
      api.touchContact(row.recipient_id, row.sender_id, preview),
    ])
    notify(row.recipient_id, 'message', saved)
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

    let row
    let previewText
    if (draft.file) {
      const blob = await encryptFile(key, draft.file, chatKey)
      const mediaUrl = (await api.uploadFile(blob, `chat/${chatKey.replace(':', '_')}`, 'image.bin')).toString()
      row = api.buildMessageRow({ id, senderId: userId, recipientId: otherId, type: 'image', mediaUrl,
        content: await encryptText(key, draft.file.type || 'image/jpeg', chatKey) })
      previewText = '📷 Photo'
    } else {
      row = api.buildMessageRow({ id, senderId: userId, recipientId: otherId, type: 'text',
        content: await encryptText(key, draft.text, chatKey) })
      previewText = draft.text
    }
    const preview = await encryptText(key, previewText.slice(0, 80), chatKey)

    try {
      const saved = await deliver(row, preview)
      refreshContacts()
      return { message: saved, queued: false }
    } catch (e) {
      if (!isNetworkError(e) || draft.file) throw e
      await addToOutbox({ id, chatKey, row, preview })
      refreshOutboxCount()
      return { message: normalizeMessage({ ...row, created_at: new Date().toISOString() }), queued: true }
    }
  }, [userId, getChatCrypto, deliver, refreshContacts, refreshOutboxCount])

  // ---- Session lifecycle: polling, realtime, outbox ----
  useEffect(() => {
    if (!userId || !isConfigured) {
      setContacts([])
      profilesRef.current = {}
      setProfiles({})
      return
    }

    let stopped = false
    let attempt = 0

    getAllProfiles().then(rememberProfiles).catch(() => {})
    refreshContacts()
    flushOutbox()
    const poll = setInterval(() => { refreshContacts(); flushOutbox() }, CONTACTS_POLL_MS)
    const onOnline = () => { flushOutbox(); refreshContacts() }
    const onVisible = () => { if (!document.hidden) refreshContacts() }
    window.addEventListener('online', onOnline)
    document.addEventListener('visibilitychange', onVisible)

    const connect = () => {
      if (stopped) return
      let socket
      try {
        socket = new WebSocket(`${WS_URL}?apiKey=${encodeURIComponent(import.meta.env.VITE_ZINPREX_API_KEY)}`)
      } catch {
        return
      }
      wsRef.current = socket
      socket.onopen = () => {
        attempt = 0
        setWsConnected(true)
        socket.send(JSON.stringify({ action: 'subscribe', channel: `user:${userId}` }))
      }
      socket.onmessage = (evt) => {
        try {
          const data = JSON.parse(evt.data)
          const event = data.event || data.type
          let payload = data.payload ?? data.data
          if (!event || !payload) return
          if (event === 'message') {
            payload = normalizeMessage(payload)
            refreshContacts()
          }
          emit(event, payload)
        } catch { /* ignore non-JSON frames */ }
      }
      socket.onclose = () => {
        setWsConnected(false)
        if (stopped) return
        attempt += 1
        reconnectRef.current = setTimeout(connect, Math.min(60000, 3000 * attempt))
      }
      socket.onerror = () => socket.close()
    }
    connect()

    return () => {
      stopped = true
      clearInterval(poll)
      window.removeEventListener('online', onOnline)
      document.removeEventListener('visibilitychange', onVisible)
      clearTimeout(reconnectRef.current)
      wsRef.current?.close()
      wsRef.current = null
      setWsConnected(false)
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
    contacts, contactsError, profiles, online, wsConnected, outboxCount,
    refreshContacts, loadProfile, findUserByEmail, sendMessage, flushOutbox, notify,
    getChatCrypto, trustNewKey, decryptMessages,
    blockUser, unblockUser, clearChat, deleteChatForMe, uploadAvatar, addListener,
  }), [contacts, contactsError, profiles, online, wsConnected, outboxCount, refreshContacts, loadProfile,
    findUserByEmail, sendMessage, flushOutbox, notify, getChatCrypto, trustNewKey, decryptMessages,
    blockUser, unblockUser, clearChat, deleteChatForMe, uploadAvatar, addListener])

  return <ChatContext.Provider value={value}>{children}</ChatContext.Provider>
}

export function useChat() {
  const context = useContext(ChatContext)
  if (!context) throw new Error('useChat must be used within ChatProvider')
  return context
}
