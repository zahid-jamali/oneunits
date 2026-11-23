import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react'
import { api, normalizeProfile } from '../services/api'
import { createIdentity, unlockIdentity, clearKeyCache } from '../services/crypto'
import { saveAuth, getAuth, saveProfile, getProfile, clearChatData } from '../services/db'

const AuthContext = createContext(null)

/** Wipe everything chat-related from this device (IndexedDB + any old SW caches). */
async function wipeLocalChatData() {
  clearKeyCache()
  await clearChatData().catch(() => {})
  if ('caches' in window) {
    const names = await caches.keys().catch(() => [])
    await Promise.all(names.filter((n) => /zinprex/i.test(n)).map((n) => caches.delete(n)))
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  const [keys, setKeys] = useState(null) // { privateKey: CryptoKey (non-extractable), publicKey: base64 }
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState(null)

  // Restore session from IndexedDB on launch (local-first: works offline)
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const stored = await getAuth()
        if (stored?.user?.id && stored.keys?.privateKey) {
          const cached = await getProfile(stored.user.id)
          if (!cancelled) {
            setKeys(stored.keys)
            setUser({ ...stored.user, ...(cached || {}) })
          }
          api.getProfile(stored.user.id).then(async (fresh) => {
            if (fresh && !cancelled) {
              await saveProfile(fresh)
              setUser((u) => (u ? { ...u, ...fresh } : u))
            }
          }).catch(() => {})
        } else if (stored) {
          // Old/incomplete session without encryption keys: require a fresh sign-in
          await wipeLocalChatData()
        }
      } catch (e) {
        console.error('Auth init error:', e)
      } finally {
        if (!cancelled) setLoading(false)
      }
    })()
    return () => { cancelled = true }
  }, [])

  // Sets up (or unlocks) the user's end-to-end encryption keys, then stores the session.
  const establishSession = useCallback(async (res, password, displayName) => {
    if (!res?.user?.id) throw new Error(res?.message || 'Unexpected response from server')

    let row = await api.getProfileRow(res.user.id)
    let local
    let resetKeys = false

    if (!row) {
      const identity = await createIdentity(password)
      row = await api.createProfile(res.user, displayName, identity.server)
      local = identity.local
    } else if (row.enc_private_key && row.key_salt && row.public_key) {
      try {
        local = await unlockIdentity(password, {
          publicKey: row.public_key,
          encPrivateKey: row.enc_private_key,
          keySalt: row.key_salt,
        })
      } catch {
        // Password was reset since the keys were made: old messages can't be decrypted
        resetKeys = true
      }
    } else {
      resetKeys = !!row.public_key
    }

    if (!local) {
      const identity = await createIdentity(password)
      await api.setIdentity(res.user.id, identity.server)
      row = { ...row, public_key: identity.server.publicKey }
      local = identity.local
    }

    const profile = normalizeProfile(row)
    const sessionUser = { id: res.user.id, email: res.user.email, isVerified: res.user.isVerified }
    await saveAuth({ user: sessionUser, keys: local })
    await saveProfile(profile)
    setKeys(local)
    setUser({ ...sessionUser, ...profile })
    if (resetKeys) setNotice('Your password changed, so a new encryption key was created. Older messages can no longer be decrypted.')
    return { success: true, needsOtp: res.user.isVerified === false }
  }, [])

  const signup = useCallback(async (email, password, displayName) => {
    try {
      const res = await api.signup(email.trim().toLowerCase(), password, { displayName })
      return await establishSession(res, password, displayName)
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [establishSession])

  const login = useCallback(async (email, password) => {
    try {
      const res = await api.login(email.trim().toLowerCase(), password)
      return await establishSession(res, password)
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [establishSession])

  const verifyOtp = useCallback(async (email, otp) => {
    try {
      await api.verifyOtp(email, otp)
      const auth = await getAuth()
      if (auth) await saveAuth({ ...auth, user: { ...auth.user, isVerified: true } })
      setUser((u) => (u ? { ...u, isVerified: true } : u))
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [])

  const forgotPassword = useCallback(async (email) => {
    try {
      await api.forgotPassword(email.trim().toLowerCase())
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [])

  const resetPassword = useCallback(async (email, otp, newPassword) => {
    try {
      await api.resetPassword(email.trim().toLowerCase(), otp, newPassword)
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [])

  const logout = useCallback(async () => {
    await wipeLocalChatData()
    setKeys(null)
    setUser(null)
  }, [])

  const updateProfile = useCallback(async (updates) => {
    if (!user) return { success: false, error: 'Not logged in' }
    try {
      await api.updateProfile(user.id, updates)
      const profile = {
        userId: user.id,
        email: user.email,
        displayName: updates.displayName,
        bio: updates.bio,
        avatarUrl: updates.avatarUrl,
        publicKey: user.publicKey,
      }
      await saveProfile(profile)
      setUser((u) => ({ ...u, ...profile }))
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [user])

  const value = useMemo(() => ({
    user,
    keys,
    loading,
    notice,
    clearNotice: () => setNotice(null),
    signup,
    login,
    verifyOtp,
    forgotPassword,
    resetPassword,
    logout,
    updateProfile,
    isAuthenticated: !!user && !!keys,
  }), [user, keys, loading, notice, signup, login, verifyOtp, forgotPassword, resetPassword, logout, updateProfile])

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (!context) throw new Error('useAuth must be used within AuthProvider')
  return context
}
