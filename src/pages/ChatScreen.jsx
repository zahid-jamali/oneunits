import { useState, useEffect, useRef, useCallback } from 'react'
import { useParams, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useChat } from '../context/ChatContext'
import { usePrivacy } from '../context/PrivacyContext'
import { api, getChatKey } from '../services/api'
import { decryptFile, safetyNumber } from '../services/crypto'
import { getMessages as getCachedMessages, replaceChatMessages, getOutbox } from '../services/db'
import Avatar from '../components/Avatar'
import { SheetButton } from './ChatList'

const POLL_FAST_MS = 5000 // realtime socket down
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_VIDEO_BYTES = 25 * 1024 * 1024 // encrypted in memory on the phone, so keep it modest
const POLL_SLOW_MS = 30000 // safety net when realtime is up

const signature = (list) => list.map((m) => `${m.id}${m.readAt ? 'r' : ''}${m.deletedForEveryone ? 'x' : ''}${m.deletedForSender ? 's' : ''}${m.deletedForRecipient ? 'd' : ''}`).join('|')

export default function ChatScreen() {
  const { user, keys } = useAuth()
  const me = user.id
  const { userId: otherId } = useParams()
  const navigate = useNavigate()
  const { openFilePicker } = usePrivacy()
  const {
    profiles, loadProfile, sendMessage, notifyUpdate, deleteForEveryone, addListener, blockUser, unblockUser, clearChat,
    online, wsConnected, decryptMessages, getChatCrypto, trustNewKey,
  } = useChat()

  const chatKey = getChatKey(me, otherId)
  const profile = profiles[otherId]

  const [raw, setRaw] = useState([]) // server rows (encrypted)
  const [messages, setMessages] = useState([]) // decrypted for display
  const [pending, setPending] = useState([]) // sending / queued / failed
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [cryptoState, setCryptoState] = useState({ ok: true })
  const [text, setText] = useState('')
  const [uploading, setUploading] = useState(false)
  const [blockState, setBlockState] = useState({ iBlocked: false, blockedMe: false })
  const [sheetMsg, setSheetMsg] = useState(null)
  const [showMenu, setShowMenu] = useState(false)
  const [safety, setSafety] = useState(null)

  const endRef = useRef(null)
  const fileRef = useRef(null)
  const pressTimer = useRef(null)
  const markingRef = useRef(new Set())
  const sigRef = useRef('')

  // ---- Encryption status for this chat ----
  const checkCrypto = useCallback(async () => {
    const { key, error, keyChanged } = await getChatCrypto(otherId)
    setCryptoState(key ? { ok: true } : { ok: false, error, keyChanged })
  }, [getChatCrypto, otherId])

  // ---- Read receipts ----
  const markIncomingRead = useCallback(async (list) => {
    const unread = list.filter((m) => m.recipientId === me && !m.readAt && !markingRef.current.has(m.id))
    if (!unread.length || document.hidden) return
    unread.forEach((m) => markingRef.current.add(m.id))
    await Promise.all(unread.map((m) => api.markRead(m.id).catch(() => {})))
    notifyUpdate(otherId, unread[unread.length - 1].id)
  }, [me, otherId, notifyUpdate])

  // ---- Load from server (only re-render / re-cache when something changed) ----
  const fetchMessages = useCallback(async ({ force = false } = {}) => {
    if (document.hidden && !force) return
    try {
      const list = await api.getMessages(chatKey)
      setLoadError('')
      const sig = signature(list)
      if (sig !== sigRef.current) {
        sigRef.current = sig
        setRaw(list)
        replaceChatMessages(chatKey, list).catch(() => {}) // stored encrypted at rest
      }
    } catch (e) {
      if (navigator.onLine) setLoadError(e.message)
    } finally {
      setLoading(false)
    }
  }, [chatKey])

  useEffect(() => {
    let cancelled = false
    sigRef.current = ''
    setLoading(true)
    setRaw([])
    setPending([])
    loadProfile(otherId).then(checkCrypto)
    // 1) instant render from IndexedDB, 2) queued outbox items, 3) fresh server data
    getCachedMessages(chatKey, 500).then((cached) => {
      if (!cancelled && cached.length && !sigRef.current) {
        setRaw(cached)
        setLoading(false)
      }
    }).catch(() => {})
    getOutbox().then((items) => {
      if (cancelled) return
      const mine = items.filter((i) => i.chatKey === chatKey)
      if (mine.length) setPending(mine.map((i) => ({ id: i.id, senderId: me, recipientId: otherId, chatKey, type: i.row.type, createdAt: i.createdAt, status: 'queued', draft: null })))
    }).catch(() => {})
    fetchMessages({ force: true })
    api.isBlockedEitherWay(me, otherId).then((s) => !cancelled && setBlockState(s)).catch(() => {})
    return () => { cancelled = true }
  }, [chatKey, me, otherId, loadProfile, fetchMessages, checkCrypto])

  // Verify + decrypt whenever the raw list or keys change. Only verified messages are
  // shown and get read receipts; rows that fail verification are dropped silently.
  useEffect(() => {
    let cancelled = false
    decryptMessages(otherId, raw).then((list) => {
      if (cancelled) return
      setMessages(list)
      markIncomingRead(list)
    })
    return () => { cancelled = true }
  }, [raw, otherId, decryptMessages, markIncomingRead, cryptoState.ok])

  // ---- Polling fallback ----
  useEffect(() => {
    const id = setInterval(fetchMessages, wsConnected ? POLL_SLOW_MS : POLL_FAST_MS)
    const onVisible = () => !document.hidden && fetchMessages()
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      clearInterval(id)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [fetchMessages, wsConnected])

  // ---- Realtime + outbox events ----
  useEffect(() => addListener((event, payload) => {
    if (payload?.chatKey !== chatKey) return
    if (event === 'message') {
      setRaw((prev) => (prev.some((m) => m.id === payload.id) ? prev : [...prev, payload]))
    } else if (event === 'outbox-sent') {
      setPending((p) => p.filter((x) => x.id !== payload.message.id))
      fetchMessages({ force: true })
    } else if (event === 'update' || event === 'cleared') {
      fetchMessages({ force: true })
    }
  }), [addListener, chatKey, fetchMessages])

  // ---- Visible list ----
  const visible = [
    ...messages.filter((m) => !(m.senderId === me ? m.deletedForSender : m.deletedForRecipient)),
    ...pending.filter((p) => !messages.some((m) => m.id === p.id)),
  ]
  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' })
  }, [visible.length])

  // ---- Send ----
  const blocked = blockState.iBlocked || blockState.blockedMe
  const canSend = !blocked && cryptoState.ok

  const doSend = async (draft, id = crypto.randomUUID()) => {
    const kind = draft.file ? (draft.file.type?.startsWith('video/') ? 'video' : 'image') : 'text'
    const preview = { id, senderId: me, recipientId: otherId, chatKey, type: kind,
      text: draft.text, localUrl: draft.file ? URL.createObjectURL(draft.file) : null, createdAt: Date.now(), status: 'sending', draft }
    setPending((p) => [...p.filter((x) => x.id !== id), preview])
    try {
      const { message, queued } = await sendMessage(otherId, draft, id)
      if (queued) {
        setPending((p) => p.map((x) => (x.id === id ? { ...x, status: 'queued' } : x)))
      } else {
        setPending((p) => p.filter((x) => x.id !== id))
        setRaw((prev) => [...prev.filter((m) => m.id !== message.id), message])
      }
    } catch (e) {
      setPending((p) => p.map((x) => (x.id === id ? { ...x, status: 'failed', error: e.message } : x)))
    }
  }

  const handleSend = () => {
    const content = text.trim()
    if (!content || !canSend) return
    setText('')
    doSend({ text: content })
  }

  const handleMedia = async (e) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    const isVideo = file.type.startsWith('video/')
    if (!isVideo && !file.type.startsWith('image/')) return alert('Please choose a photo or a video')
    if (isVideo && file.size > MAX_VIDEO_BYTES) return alert('Video must be under 25MB')
    if (!isVideo && file.size > MAX_IMAGE_BYTES) return alert('Photo must be under 10MB')
    setUploading(true)
    await doSend({ file })
    setUploading(false)
  }

  // ---- Message actions ----
  const startPress = (msg) => {
    clearTimeout(pressTimer.current)
    pressTimer.current = setTimeout(() => setSheetMsg(msg), 500)
  }
  const cancelPress = () => clearTimeout(pressTimer.current)

  const deleteMsg = async (forEveryone) => {
    const msg = sheetMsg
    setSheetMsg(null)
    if (!msg) return
    if (msg.status) {
      setPending((p) => p.filter((x) => x.id !== msg.id))
      return
    }
    try {
      if (forEveryone) {
        await deleteForEveryone(msg)
      } else {
        await api.deleteMessageForMe(msg, me)
      }
      fetchMessages({ force: true })
    } catch (e) {
      alert(e.message)
    }
  }

  const copyMsg = async () => {
    try { await navigator.clipboard.writeText(sheetMsg?.text || '') } catch { /* ignore */ }
    setSheetMsg(null)
  }

  const toggleBlock = async () => {
    setShowMenu(false)
    if (blockState.iBlocked) {
      const res = await unblockUser(otherId)
      if (res.success) setBlockState((s) => ({ ...s, iBlocked: false }))
      else alert(res.error)
    } else if (confirm("Block this user? They won't be able to message you.")) {
      const res = await blockUser(otherId)
      if (res.success) setBlockState((s) => ({ ...s, iBlocked: true }))
      else alert(res.error)
    }
  }

  const handleClear = async () => {
    setShowMenu(false)
    if (!confirm('Clear all messages in this chat for you?')) return
    const res = await clearChat(otherId)
    if (res.success) fetchMessages({ force: true })
    else alert(res.error)
  }

  const showSafety = async () => {
    setShowMenu(false)
    const p = await loadProfile(otherId, { force: true })
    if (!p?.publicKey || !keys?.publicKey) return alert('Encryption is not set up for this chat yet.')
    setSafety(await safetyNumber(keys.publicKey, p.publicKey))
  }

  const acceptNewKey = async () => {
    if (!confirm('Only continue if you verified the new safety number with this person (in person or on a call). Trust the new key?')) return
    await trustNewKey(otherId)
    await checkCrypto()
  }

  // ---- Render ----
  const dayLabel = (ts) => {
    const d = new Date(ts)
    const today = new Date()
    const y = new Date(); y.setDate(today.getDate() - 1)
    if (d.toDateString() === today.toDateString()) return 'Today'
    if (d.toDateString() === y.toDateString()) return 'Yesterday'
    return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' })
  }
  let lastDay = null

  return (
    <div className="h-full bg-paint-bg flex flex-col">
      <header className="bg-paint-surface border-b border-paint-border px-2 py-2 pt-[max(0.5rem,env(safe-area-inset-top))] flex items-center gap-2">
        <button onClick={() => navigate('/chats')} className="p-2 rounded-lg hover:bg-paint-surfaceHover text-paint-text" aria-label="Back">
          <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" /></svg>
        </button>
        <Avatar profile={profile} />
        <div className="flex-1 min-w-0">
          <h2 className="font-semibold text-paint-text truncate">{profile?.displayName || 'Loading...'}</h2>
          <p className="text-xs text-paint-textMuted truncate flex items-center gap-1">
            {cryptoState.ok ? <><LockIcon /> End-to-end encrypted</> : profile?.email}
          </p>
        </div>
        <button onClick={() => setShowMenu(true)} className="p-2 rounded-lg hover:bg-paint-surfaceHover text-paint-text" aria-label="Chat options">
          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
        </button>
      </header>

      {!online && <div className="bg-yellow-500/15 text-yellow-300 text-xs text-center py-1">Offline: messages will send when you reconnect</div>}
      {loadError && <div className="bg-paint-secondary/10 text-paint-secondary text-xs text-center py-1.5 px-3">{loadError}</div>}
      {!cryptoState.ok && cryptoState.error && (
        <div className="bg-paint-secondary/10 text-paint-secondary text-xs text-center py-2 px-3">
          {cryptoState.error}
          {cryptoState.keyChanged && (
            <span className="block mt-1">
              <button className="underline mr-3" onClick={showSafety}>View safety number</button>
              <button className="underline" onClick={acceptNewKey}>Trust new key</button>
            </span>
          )}
        </div>
      )}

      <div className="flex-1 overflow-y-auto px-3 py-4 space-y-1.5">
        {loading && visible.length === 0 && (
          <div className="flex justify-center py-10">
            <div className="animate-spin w-7 h-7 border-2 border-paint-primary border-t-transparent rounded-full" />
          </div>
        )}
        {!loading && visible.length === 0 && (
          <div className="text-center text-paint-textMuted text-sm py-10 space-y-2">
            <p>No messages yet. Say hi 👋</p>
            {cryptoState.ok && <p className="text-xs text-paint-textDim flex items-center justify-center gap-1"><LockIcon /> Messages are end-to-end encrypted</p>}
          </div>
        )}

        {visible.map((msg) => {
          const own = msg.senderId === me
          const day = dayLabel(msg.createdAt)
          const showDay = day !== lastDay
          lastDay = day
          return (
            <div key={msg.id}>
              {showDay && (
                <div className="flex justify-center my-3">
                  <span className="text-[11px] text-paint-textMuted bg-paint-surface px-3 py-1 rounded-full">{day}</span>
                </div>
              )}
              <div className={`flex ${own ? 'justify-end' : 'justify-start'}`}>
                <div
                  className={`${own ? 'msg-bubble-sent' : 'msg-bubble-received'} select-text`}
                  onTouchStart={() => startPress(msg)} onTouchEnd={cancelPress} onTouchMove={cancelPress}
                  onContextMenu={(e) => { e.preventDefault(); setSheetMsg(msg) }}
                >
                  {msg.deletedForEveryone ? (
                    <span className="italic text-sm opacity-70">🚫 This message was deleted</span>
                  ) : msg.decryptError ? (
                    <span className="italic text-sm opacity-70">🔒 {msg.decryptError}</span>
                  ) : msg.type === 'image' || msg.type === 'video' ? (
                    msg.localUrl
                      ? (msg.type === 'video'
                        ? <video src={msg.localUrl} className="max-w-[240px] max-h-80 rounded-lg opacity-80" muted playsInline />
                        : <img src={msg.localUrl} alt="Sending" className="max-w-[240px] max-h-80 rounded-lg opacity-80" />)
                      : <EncryptedMedia msg={msg} otherId={otherId} getChatCrypto={getChatCrypto} />
                  ) : (
                    <p className="text-sm whitespace-pre-wrap break-words">{msg.text}</p>
                  )}
                  <div className={`flex items-center justify-end gap-1 mt-0.5 text-[10px] ${own ? 'text-paint-bg/70' : 'text-paint-textDim'}`}>
                    <span>{new Date(msg.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>
                    {own && !msg.deletedForEveryone && (
                      msg.status === 'sending' ? <span>🕓</span>
                        : msg.status === 'queued' ? <span title="Will send when online">⏳</span>
                          : msg.status === 'failed' ? (
                            <button className="text-red-700 font-bold" title={msg.error}
                              onClick={() => (msg.draft ? doSend(msg.draft, msg.id) : null)}>⚠ Retry</button>
                          ) : msg.readAt ? <span className="text-blue-700 font-bold">✓✓</span>
                            : <span>✓</span>
                    )}
                  </div>
                </div>
              </div>
            </div>
          )
        })}
        <div ref={endRef} />
      </div>

      {blocked ? (
        <div className="bg-paint-toolbar border-t border-paint-border p-4 text-center text-sm text-paint-textMuted pb-[max(1rem,env(safe-area-inset-bottom))]">
          {blockState.iBlocked ? (
            <>You blocked this user. <button className="text-paint-primary font-medium" onClick={toggleBlock}>Unblock</button></>
          ) : 'You can no longer message this user.'}
        </div>
      ) : (
        <div className="bg-paint-toolbar border-t border-paint-border pb-[env(safe-area-inset-bottom)]">
          <div className="flex items-end gap-2 p-3">
            <button onClick={() => openFilePicker(fileRef.current)} disabled={uploading || !canSend || !online}
              className="p-3 rounded-full bg-paint-surface hover:bg-paint-surfaceHover text-paint-text flex-shrink-0 disabled:opacity-50" aria-label="Send photo or video">
              {uploading ? (
                <span className="block w-5 h-5 border-2 border-paint-primary border-t-transparent rounded-full animate-spin" />
              ) : (
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16l4.586-4.586a2 2 0 012.828 0L16 16m-2-2l1.586-1.586a2 2 0 012.828 0L20 14m-6-6h.01M6 20h12a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v12a2 2 0 002 2z" /></svg>
              )}
            </button>
            <input ref={fileRef} type="file" accept="image/*,video/*" className="hidden" onChange={handleMedia} />
            <textarea
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() } }}
              placeholder={canSend ? 'Message...' : 'Messaging unavailable'}
              disabled={!canSend}
              className="chat-input min-h-[44px] max-h-32 disabled:opacity-50"
              rows={1}
            />
            <button onClick={handleSend} disabled={!text.trim() || !canSend}
              className="p-3 rounded-full bg-paint-primary text-paint-bg hover:bg-paint-primaryHover disabled:opacity-50 flex-shrink-0" aria-label="Send">
              <svg className="w-5 h-5 rotate-90" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 19l9 2-9-18-9 18 9-2zm0 0v-8" /></svg>
            </button>
          </div>
        </div>
      )}

      {sheetMsg && (
        <Sheet onClose={() => setSheetMsg(null)}>
          {sheetMsg.type === 'text' && sheetMsg.text && <SheetButton onClick={copyMsg}>Copy text</SheetButton>}
          <SheetButton danger onClick={() => deleteMsg(false)}>Delete for me</SheetButton>
          {sheetMsg.senderId === me && !sheetMsg.deletedForEveryone && !sheetMsg.status && (
            <SheetButton danger onClick={() => deleteMsg(true)}>Delete for everyone</SheetButton>
          )}
          <SheetButton center onClick={() => setSheetMsg(null)}>Cancel</SheetButton>
        </Sheet>
      )}

      {showMenu && (
        <Sheet onClose={() => setShowMenu(false)}>
          <SheetButton onClick={showSafety}>Verify encryption (safety number)</SheetButton>
          <SheetButton onClick={handleClear}>Clear messages</SheetButton>
          <SheetButton danger onClick={toggleBlock}>{blockState.iBlocked ? 'Unblock user' : 'Block user'}</SheetButton>
          <SheetButton center onClick={() => setShowMenu(false)}>Cancel</SheetButton>
        </Sheet>
      )}

      {safety && (
        <Sheet onClose={() => setSafety(null)}>
          <div className="px-2 pb-2 text-center">
            <p className="text-paint-text font-medium mb-1 flex items-center justify-center gap-1"><LockIcon /> Safety number</p>
            <p className="text-paint-textMuted text-xs mb-4">Compare this with {profile?.displayName || 'your contact'}'s screen. If the numbers match, your chat is private.</p>
            <p className="font-mono text-paint-primary text-lg tracking-wider leading-relaxed">{safety}</p>
          </div>
          <SheetButton center onClick={() => setSafety(null)}>Done</SheetButton>
        </Sheet>
      )}
    </div>
  )
}

function Sheet({ children, onClose }) {
  return (
    <div className="fixed inset-0 z-50 bg-black/50 animate-fade-in" onClick={onClose}>
      <div className="absolute bottom-0 left-0 right-0 bg-paint-surface rounded-t-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] animate-slide-up max-w-lg mx-auto" onClick={(e) => e.stopPropagation()}>
        <div className="w-10 h-1 mx-auto mb-3 bg-paint-border rounded-full" />
        <div className="space-y-1">{children}</div>
      </div>
    </div>
  )
}

function LockIcon() {
  return (
    <svg className="w-3 h-3 inline-block" fill="currentColor" viewBox="0 0 20 20" aria-hidden="true">
      <path fillRule="evenodd" d="M10 1a4.5 4.5 0 00-4.5 4.5V9H5a2 2 0 00-2 2v6a2 2 0 002 2h10a2 2 0 002-2v-6a2 2 0 00-2-2h-.5V5.5A4.5 4.5 0 0010 1zm3 8V5.5a3 3 0 10-6 0V9h6z" clipRule="evenodd" />
    </svg>
  )
}

// Downloads an encrypted photo/video, decrypts it in memory and shows it via a blob: URL.
// The file lives in a private bucket: a short-lived download link is requested first.
const mediaCache = new Map() // message id -> blob: URL
function EncryptedMedia({ msg, otherId, getChatCrypto }) {
  const [src, setSrc] = useState(mediaCache.get(msg.id) || null)
  const [failed, setFailed] = useState(false)
  const isVideo = msg.type === 'video'

  useEffect(() => {
    if (src) return
    let cancelled = false
    ;(async () => {
      try {
        const url = await api.resolveMedia(msg.mediaUrl)
        if (!url) throw new Error('no file')
        const { key } = await getChatCrypto(otherId)
        if (!key) throw new Error('no key')
        const res = await fetch(url, { referrerPolicy: 'no-referrer' })
        if (!res.ok) throw new Error('download failed')
        const blob = await decryptFile(key, await res.arrayBuffer(), msg.chatKey, msg.text, isVideo ? 'video' : 'image')
        const objectUrl = URL.createObjectURL(blob)
        mediaCache.set(msg.id, objectUrl)
        if (!cancelled) setSrc(objectUrl)
      } catch {
        if (!cancelled) setFailed(true)
      }
    })()
    return () => { cancelled = true }
  }, [msg, otherId, getChatCrypto, src, isVideo])

  if (failed) return <span className="italic text-sm opacity-70">{isVideo ? '🎥 Video unavailable' : '🖼 Image unavailable'}</span>
  if (!src) return <div className="w-48 h-48 rounded-lg bg-black/20 animate-pulse" />
  if (isVideo) return <video src={src} controls playsInline preload="metadata" className="max-w-[260px] max-h-80 rounded-lg bg-black" />
  return (
    <a href={src} target="_blank" rel="noreferrer">
      <img src={src} alt="Shared" className="max-w-[240px] max-h-80 rounded-lg" />
    </a>
  )
}
