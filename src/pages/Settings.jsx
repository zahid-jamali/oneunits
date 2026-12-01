import { useState, useEffect, useCallback } from 'react'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useChat } from '../context/ChatContext'
import { usePaint } from '../context/PaintContext'
import { usePrivacy } from '../context/PrivacyContext'
import { api } from '../services/api'
import { getDrawings, deleteDrawing, clearChatData } from '../services/db'
import BottomNav from '../components/BottomNav'
import Avatar from '../components/Avatar'

function Row({ title, subtitle, onClick, danger, right }) {
  return (
    <button onClick={onClick}
      className="w-full flex items-center justify-between gap-3 px-4 py-3 text-left hover:bg-paint-surfaceHover transition-colors border-b border-paint-border last:border-b-0">
      <div className="min-w-0">
        <p className={`font-medium ${danger ? 'text-paint-secondary' : 'text-paint-text'}`}>{title}</p>
        {subtitle && <p className="text-paint-textMuted text-sm">{subtitle}</p>}
      </div>
      {right ?? (
        <svg className="w-5 h-5 text-paint-textDim flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
      )}
    </button>
  )
}

function Section({ title, danger, children }) {
  return (
    <section className="mb-6">
      <h2 className={`text-xs font-semibold uppercase tracking-wide mb-2 px-2 ${danger ? 'text-paint-secondary' : 'text-paint-textMuted'}`}>{title}</h2>
      <div className="bg-paint-surface border border-paint-border rounded-xl overflow-hidden">{children}</div>
    </section>
  )
}

export default function Settings() {
  const navigate = useNavigate()
  const { user, logout } = useAuth()
  const { unblockUser, loadProfile, profiles, wsConnected, realtimeDetail } = useChat()
  const { drawings } = usePaint()
  const { lock } = usePrivacy()
  const [blocked, setBlocked] = useState(null)
  const [showBlocked, setShowBlocked] = useState(false)
  const [msg, setMsg] = useState('')

  const flash = (t) => { setMsg(t); setTimeout(() => setMsg(''), 2500) }

  const loadBlocked = useCallback(async () => {
    try {
      const ids = await api.getBlockedUsers(user.id)
      setBlocked(ids)
      ids.forEach((id) => loadProfile(id))
    } catch (e) {
      setBlocked([])
      flash(e.message)
    }
  }, [user.id, loadProfile])

  useEffect(() => { if (showBlocked) loadBlocked() }, [showBlocked, loadBlocked])

  const handleUnblock = async (id) => {
    const res = await unblockUser(id)
    if (res.success) setBlocked((b) => b.filter((x) => x !== id))
    else flash(res.error)
  }

  const clearDrawings = async () => {
    if (!confirm('Delete all saved drawings from the gallery?')) return
    const all = await getDrawings()
    await Promise.all(all.map((d) => deleteDrawing(d.id)))
    window.location.reload()
  }

  const clearCache = async () => {
    if (!confirm('Remove cached chats from this device? Your messages stay on the server.')) return
    const keepUser = user
    await clearChatData()
    // clearChatData also removes the saved session; sign out cleanly
    lock()
    await logout()
    flash(`Cleared local data for ${keepUser.email}`)
  }

  const exportData = async () => {
    const data = { exportedAt: new Date().toISOString(), user: { id: user.id, email: user.email, displayName: user.displayName }, drawings: await getDrawings() }
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' })
    const a = document.createElement('a')
    a.href = URL.createObjectURL(blob)
    a.download = `paint-export-${Date.now()}.json`
    a.click()
    URL.revokeObjectURL(a.href)
  }

  const handleLogout = async () => {
    if (!confirm('Are you sure you want to logout?')) return
    lock()
    await logout()
  }

  return (
    <div className="h-full bg-paint-bg flex flex-col">
      <header className="bg-paint-surface border-b border-paint-border px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <h1 className="text-xl font-bold text-paint-text">Settings</h1>
      </header>

      {msg && <div className="bg-paint-primary/10 text-paint-primary text-sm text-center py-2">{msg}</div>}

      <div className="flex-1 overflow-y-auto p-4 scrollbar-hide max-w-xl w-full mx-auto">
        <Section title="Account">
          <Row title="Profile" subtitle={user.email} onClick={() => navigate('/profile')} />
          <Row title="Change password" subtitle="Reset with a code sent to your email"
            onClick={async () => { navigate('/forgot-password'); await logout() }} />
        </Section>

        <Section title="Privacy">
          <Row title="Blocked users" subtitle="People who can't message you"
            onClick={() => setShowBlocked((v) => !v)}
            right={<span className="text-paint-textDim text-sm">{showBlocked ? 'Hide' : 'Show'}</span>} />
          {showBlocked && (
            <div className="px-4 py-2 border-t border-paint-border">
              {blocked === null ? (
                <p className="text-paint-textMuted text-sm py-2">Loading...</p>
              ) : blocked.length === 0 ? (
                <p className="text-paint-textMuted text-sm py-2">No blocked users</p>
              ) : blocked.map((id) => (
                <div key={id} className="flex items-center gap-3 py-2">
                  <Avatar profile={profiles[id]} size="w-8 h-8" text="text-sm" />
                  <span className="flex-1 truncate text-paint-text text-sm">{profiles[id]?.displayName || profiles[id]?.email || id}</span>
                  <button onClick={() => handleUnblock(id)} className="text-paint-primary text-sm font-medium">Unblock</button>
                </div>
              ))}
            </div>
          )}
        </Section>

        <Section title="Data & storage">
          <Row title="Clear drawings" subtitle={`${drawings.length} saved in gallery`} onClick={clearDrawings} />
          <Row title="Export data" subtitle="Download your drawings & account info (JSON)" onClick={exportData} />
          <Row title="Clear chat cache" subtitle="Removes cached chats on this device and signs out" onClick={clearCache} />
        </Section>

        <Section title="About">
          <div className="px-4 py-3">
            <p className="text-paint-text font-medium">oneUnits</p>
            <p className="text-paint-textMuted text-sm">Version {__APP_VERSION__} · build {__APP_BUILD__}</p>
          </div>
          <div className="px-4 py-3 border-t border-paint-border">
            <p className="text-paint-text font-medium">Realtime</p>
            <p className={`text-sm break-words ${wsConnected ? 'text-paint-primary' : 'text-paint-textMuted'}`}>
              {wsConnected ? 'Live' : `Not live: ${realtimeDetail}`}
            </p>
          </div>
        </Section>

        <Section title="Session" danger>
          <Row title="Logout" subtitle="Sign out and return to Paint" danger onClick={handleLogout} />
        </Section>
      </div>

      <BottomNav active="settings" />
    </div>
  )
}
