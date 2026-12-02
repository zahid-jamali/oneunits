import { useState, useEffect, useRef } from 'react'
import useMediaUrl from '../hooks/useMediaUrl'
import { useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { useChat } from '../context/ChatContext'
import { usePrivacy } from '../context/PrivacyContext'
import BottomNav from '../components/BottomNav'

export default function Profile() {
  const navigate = useNavigate()
  const { user, updateProfile, logout } = useAuth()
  const { uploadAvatar } = useChat()
  const { openFilePicker, lock } = usePrivacy()

  const [displayName, setDisplayName] = useState('')
  const [bio, setBio] = useState('')
  const [avatarUrl, setAvatarUrl] = useState('')
  const avatarSrc = useMediaUrl(avatarUrl)
  const [avatarPreview, setAvatarPreview] = useState(null)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const [success, setSuccess] = useState('')
  const fileInputRef = useRef(null)

  useEffect(() => {
    if (user) {
      setDisplayName(user.displayName || '')
      setBio(user.bio || '')
      setAvatarUrl(user.avatarUrl || '')
    }
  }, [user])

  const handleAvatarSelect = () => {
    openFilePicker(fileInputRef.current)
  }

  const handleAvatarChange = async (e) => {
    const file = e.target.files[0]
    if (!file) return

    // Validate file
    if (!file.type.startsWith('image/')) {
      setError('Please select an image file')
      return
    }
    if (file.size > 5 * 1024 * 1024) {
      setError('Image must be less than 5MB')
      return
    }

    // Preview
    const preview = URL.createObjectURL(file)
    setAvatarPreview(preview)

    // Upload
    setError('')
    setSaving(true)
    const res = await uploadAvatar(file)
    if (res.success) {
      setAvatarUrl(res.url)
      const saved = await updateProfile({ displayName, bio, avatarUrl: res.url })
      if (saved.success) setSuccess('Profile picture updated!')
      else setError(saved.error)
    } else {
      setError(res.error || 'Failed to upload image')
      setAvatarPreview(null)
    }
    setSaving(false)
  }

  const handleSave = async () => {
    setError('')
    setSuccess('')
    setSaving(true)

    const res = await updateProfile({
      displayName,
      bio,
      avatarUrl,
    })

    if (res.success) {
      setSuccess('Profile saved!')
      setTimeout(() => setSuccess(''), 3000)
    } else {
      setError(res.error || 'Failed to save profile')
    }
    setSaving(false)
  }

  const handleLogout = async () => {
    if (confirm('Are you sure you want to logout?')) {
      lock()
      await logout()
    }
  }

  return (
    <div className="h-full bg-paint-bg flex flex-col">
      {/* Header */}
      <header className="bg-paint-surface border-b border-paint-border px-4 py-3 pt-[max(0.75rem,env(safe-area-inset-top))] flex items-center justify-between">
        <h1 className="text-xl font-bold text-paint-text">Profile</h1>
        <button
          onClick={() => navigate('/chats')}
          className="p-2 rounded-lg hover:bg-paint-surfaceHover transition-colors"
        >
          <svg className="w-5 h-5 text-paint-text" fill="none" stroke="currentColor" viewBox="0 0 24 24">
            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
          </svg>
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 scrollbar-hide">
        {/* Avatar Section */}
        <div className="flex flex-col items-center py-8">
          <div className="relative">
            {avatarPreview ? (
              <img
                src={avatarPreview}
                alt="Profile preview"
                className="w-28 h-28 rounded-full object-cover border-4 border-paint-border"
              />
            ) : avatarSrc ? (
              <img
                src={avatarSrc}
                alt="Profile picture"
                className="w-28 h-28 rounded-full object-cover border-4 border-paint-border"
              />
            ) : (
              <div className="w-28 h-28 rounded-full bg-paint-primary/20 flex items-center justify-center border-4 border-paint-border">
                <span className="text-paint-primary font-bold text-4xl">
                  {displayName?.[0]?.toUpperCase() || user?.email?.[0]?.toUpperCase() || '?'}
                </span>
              </div>
            )}

            <button
              onClick={handleAvatarSelect}
              className="absolute bottom-0 right-0 w-10 h-10 rounded-full bg-paint-primary text-paint-bg flex items-center justify-center shadow-lg border-2 border-paint-bg"
              disabled={saving}
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.232 5.232l3.536 3.536m-2.036-5.036a2.5 2.5 0 113.536 3.536L6.5 21.036H3v-3.572L16.732 3.732z" />
              </svg>
            </button>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            onChange={handleAvatarChange}
            className="hidden"
          />

          <p className="text-paint-textMuted text-sm mt-2">Tap to change photo</p>
        </div>

        {/* Form */}
        <form onSubmit={(e) => { e.preventDefault(); handleSave() }} className="space-y-6 max-w-md mx-auto">
          {error && (
            <div className="bg-paint-secondary/10 border border-paint-secondary/30 text-paint-secondary px-4 py-3 rounded-lg text-sm animate-fade-in">
              {error}
            </div>
          )}
          {success && (
            <div className="bg-paint-primary/10 border border-paint-primary/30 text-paint-primary px-4 py-3 rounded-lg text-sm animate-fade-in">
              {success}
            </div>
          )}

          <div>
            <label htmlFor="displayName" className="block text-sm font-medium text-paint-textMuted mb-1.5">
              Display Name
            </label>
            <input
              id="displayName"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="auth-input"
              placeholder="Your name"
              autoComplete="name"
            />
          </div>

          <div>
            <label htmlFor="bio" className="block text-sm font-medium text-paint-textMuted mb-1.5">
              Bio
            </label>
            <textarea
              id="bio"
              value={bio}
              onChange={(e) => setBio(e.target.value)}
              className="auth-input min-h-[100px] resize-none"
              placeholder="Tell something about yourself..."
              rows={3}
            />
          </div>

          <div className="pt-4 border-t border-paint-border">
            <h3 className="text-sm font-medium text-paint-textMuted mb-3">Account</h3>
            <div className="space-y-2 text-sm">
              <div className="flex justify-between">
                <span className="text-paint-textMuted">Email</span>
                <span className="text-paint-text truncate max-w-[60%] text-right">{user?.email}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-paint-textMuted">User ID</span>
                <span className="text-paint-textDim font-mono">{user?.id?.slice(0, 8)}...</span>
              </div>
            </div>
          </div>

          <button
            type="submit"
            className="auth-btn-primary w-full"
            disabled={saving}
          >
            {saving ? 'Saving...' : 'Save Changes'}
          </button>
        </form>

        {/* Danger Zone */}
        <div className="mt-8 max-w-md mx-auto">
          <div className="bg-paint-surface border border-paint-border rounded-xl p-4">
            <h3 className="text-sm font-medium text-paint-secondary mb-3">Danger Zone</h3>
            <button
              onClick={handleLogout}
              className="w-full py-2 px-4 text-paint-secondary font-medium text-sm hover:bg-paint-secondary/10 rounded-lg transition-colors"
            >
              Logout
            </button>
          </div>
        </div>
      </div>

      <BottomNav active="profile" />
    </div>
  )
}