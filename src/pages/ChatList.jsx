import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useChat } from '../context/ChatContext'
import { useAuth } from '../context/AuthContext'
import BottomNav from '../components/BottomNav'
import Avatar from '../components/Avatar'

export function formatRelative(ts) {
  if (!ts) return ''
  const diff = Date.now() - ts
  if (diff < 60000) return 'now'
  if (diff < 3600000) return `${Math.floor(diff / 60000)}m`
  const d = new Date(ts)
  if (d.toDateString() === new Date().toDateString()) return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })
  if (diff < 604800000) return d.toLocaleDateString([], { weekday: 'short' })
  return d.toLocaleDateString()
}

export default function ChatList() {
  const navigate = useNavigate()
  const { contacts, contactsError, profiles, findUserByEmail, deleteChatForMe, blockUser, clearChat, online, wsConnected, outboxCount } = useChat()
  const { notice, clearNotice } = useAuth()
  const [searchEmail, setSearchEmail] = useState('')
  const [searching, setSearching] = useState(false)
  const [searchError, setSearchError] = useState('')
  const [menuFor, setMenuFor] = useState(null)
  const [busy, setBusy] = useState(false)

  const handleSearch = async (e) => {
    e.preventDefault()
    if (!searchEmail.trim()) return
    setSearching(true)
    setSearchError('')
    const res = await findUserByEmail(searchEmail)
    setSearching(false)
    if (res.success) {
      setSearchEmail('')
      navigate(`/chat/${res.user.userId}`)
    } else {
      setSearchError(res.error || 'User not found')
    }
  }

  const runAction = async (fn, confirmText) => {
    if (!menuFor || !confirm(confirmText)) return
    setBusy(true)
    const res = await fn(menuFor)
    setBusy(false)
    setMenuFor(null)
    if (!res?.success) alert(res?.error || 'Action failed')
  }

  const menuProfile = menuFor ? profiles[menuFor] : null

  return (
    <div className="h-full bg-paint-bg flex flex-col">
      <header className="bg-paint-surface border-b border-paint-border px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] flex items-center justify-between">
        <h1 className="text-xl font-bold text-paint-text">Chats</h1>
        <div className="flex items-center gap-1.5">
          <span className={`w-2 h-2 rounded-full ${online && wsConnected ? 'bg-paint-primary' : online ? 'bg-yellow-400' : 'bg-paint-textDim'}`} />
          <span className="text-xs text-paint-textMuted" title={wsConnected ? 'Realtime connected' : 'Syncing every few seconds'}>
            {online
              ? (outboxCount ? `Sending ${outboxCount}…` : wsConnected ? 'Live' : 'Syncing')
              : `Offline${outboxCount ? ` · ${outboxCount} queued` : ''}`}
          </span>
        </div>
      </header>

      <form onSubmit={handleSearch} className="px-4 py-3 border-b border-paint-border">
        <div className="relative">
          <input
            type="email"
            value={searchEmail}
            onChange={(e) => { setSearchEmail(e.target.value); setSearchError('') }}
            placeholder="Start a chat: enter their email"
            className="auth-input pr-12"
            autoComplete="off"
            disabled={searching}
          />
          <button type="submit" aria-label="Search"
            className="absolute right-3 top-1/2 -translate-y-1/2 text-paint-primary hover:text-paint-primaryHover disabled:opacity-50"
            disabled={searching || !searchEmail.trim()}>
            {searching ? (
              <span className="block w-5 h-5 border-2 border-paint-primary border-t-transparent rounded-full animate-spin" />
            ) : (
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" /></svg>
            )}
          </button>
        </div>
        {searchError && <p className="text-paint-secondary text-sm mt-1.5 animate-fade-in">{searchError}</p>}
      </form>

      {notice && (
        <div className="mx-4 mt-3 bg-yellow-500/10 border border-yellow-500/30 text-yellow-300 px-3 py-2 rounded-lg text-xs flex items-start gap-2">
          <span className="flex-1">{notice}</span>
          <button onClick={clearNotice} aria-label="Dismiss">✕</button>
        </div>
      )}

      {contactsError && (
        <div className="mx-4 mt-3 bg-paint-secondary/10 border border-paint-secondary/30 text-paint-secondary px-3 py-2 rounded-lg text-xs">
          {contactsError}
        </div>
      )}

      <div className="flex-1 overflow-y-auto scrollbar-hide">
        {contacts.length === 0 ? (
          <div className="flex flex-col items-center justify-center h-full p-8 text-center">
            <svg className="w-16 h-16 text-paint-textDim mb-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M8 12h.01M12 12h.01M16 12h.01M21 12c0 4.418-4.03 8-9 8a9.863 9.863 0 01-4.255-.949L3 20l1.395-3.72C3.512 15.042 3 13.574 3 12c0-4.418 4.03-8 9-8s9 3.582 9 8z" /></svg>
            <h2 className="text-lg font-medium text-paint-text mb-1">No chats yet</h2>
            <p className="text-paint-textMuted text-sm">Search for someone by email to start messaging</p>
          </div>
        ) : (
          <ul className="divide-y divide-paint-border">
            {contacts.map((c) => {
              const p = profiles[c.contactUserId]
              return (
                <li key={c.contactUserId} className="flex items-center hover:bg-paint-surfaceHover transition-colors">
                  <Link to={`/chat/${c.contactUserId}`} className="flex-1 min-w-0 flex items-center gap-3 pl-4 py-3">
                    <Avatar profile={p} size="w-12 h-12" />
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="font-medium text-paint-text truncate">{p?.displayName || 'Loading...'}</h3>
                        <span className="text-xs text-paint-textMuted whitespace-nowrap">{formatRelative(c.lastMessageAt)}</span>
                      </div>
                      <p className="text-sm text-paint-textMuted truncate mt-0.5">{c.lastMessage || p?.email || ''}</p>
                    </div>
                  </Link>
                  <button onClick={() => setMenuFor(c.contactUserId)} aria-label="Chat options"
                    className="px-3 py-4 text-paint-textMuted hover:text-paint-text">
                    <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><circle cx="12" cy="5" r="1.8" /><circle cx="12" cy="12" r="1.8" /><circle cx="12" cy="19" r="1.8" /></svg>
                  </button>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      <BottomNav active="chats" />

      {menuFor && (
        <div className="fixed inset-0 z-50 bg-black/50 animate-fade-in" onClick={() => !busy && setMenuFor(null)}>
          <div className="absolute bottom-0 left-0 right-0 bg-paint-surface rounded-t-2xl p-4 pb-[max(1rem,env(safe-area-inset-bottom))] animate-slide-up max-w-lg mx-auto" onClick={(e) => e.stopPropagation()}>
            <div className="w-10 h-1 mx-auto mb-3 bg-paint-border rounded-full" />
            <p className="text-paint-text font-medium text-center mb-3">{menuProfile?.displayName || 'Chat'}</p>
            <div className="space-y-1">
              <SheetButton disabled={busy} onClick={() => runAction(clearChat, 'Clear all messages in this chat for you?')}>Clear messages</SheetButton>
              <SheetButton disabled={busy} danger onClick={() => runAction(deleteChatForMe, 'Delete this chat from your list? Messages will be removed for you.')}>Delete chat</SheetButton>
              <SheetButton disabled={busy} danger onClick={() => runAction(blockUser, "Block this user? They won't be able to message you.")}>Block user</SheetButton>
              <SheetButton disabled={busy} onClick={() => setMenuFor(null)} center>Cancel</SheetButton>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function SheetButton({ children, onClick, danger, center, disabled }) {
  return (
    <button onClick={onClick} disabled={disabled}
      className={`w-full py-3 px-4 rounded-lg font-medium hover:bg-paint-surfaceHover disabled:opacity-50 ${
        center ? 'text-center text-paint-primary' : 'text-left'
      } ${danger ? 'text-paint-secondary' : center ? '' : 'text-paint-text'}`}>
      {children}
    </button>
  )
}
