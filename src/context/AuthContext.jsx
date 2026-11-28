import { createContext, useContext, useState, useEffect, useCallback, useMemo } from 'react'
import { api, normalizeProfile } from '../services/api'
import { createIdentity, createSigningKey, unlockIdentity, clearKeyCache } from '../services/crypto'
import { saveAuth, getAuth, saveProfile, getProfile, clearChatData } from '../services/db'
import { readSession, setSession, clearSession, getAccessToken, onSessionExpired } from '../services/session'

const AuthContext = createContext(null)

/** Wipe everything chat-related from this device (IndexedDB + any old SW caches). */
async function wipeLocalChatData() {
  clearKeyCache()
  clearSession()
  await clearChatData().catch(() => {})
  if ('caches' in window) {
    const names = await caches.keys().catch(() => [])
    await Promise.all(names.filter((n) => /zinprex/i.test(n)).map((n) => caches.delete(n)))
  }
}

export function AuthProvider({ children }) {
  const [user, setUser] = useState(null)
  // { privateKey, publicKey, signPrivateKey, signPublicKey } - private keys are non-extractable CryptoKeys
  const [keys, setKeys] = useState(null)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState(null)

  // Restore session from IndexedDB on launch (local-first: works offline)
  useEffect(() => {
    let cancelled = false
    ;(async () => {
      try {
        const stored = await getAuth()
        if (stored?.user?.id && stored.keys?.privateKey && stored.keys?.signPrivateKey && stored.refreshToken) {
          setSession({ refreshToken: stored.refreshToken })
          // Get a fresh access token in the background (kept in memory only). Works
          // offline too: the realtime client retries once the network is back.
          getAccessToken().catch(() => {})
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
          // Old/incomplete session (no signing key or refresh token): require a fresh sign-in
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

    const tokens = readSession(res)
    if (!tokens.refreshToken) throw new Error('Unexpected response from server (no session)')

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
          signPublicKey: row.sign_public_key,
          encSignPrivateKey: row.enc_sign_private_key,
        })
        if (!local.signPrivateKey) {
          // Account from before message signatures: add a signing key now
          const signing = await createSigningKey(password, row.key_salt)
          await api.setSigningKey(res.user.id, signing.server)
          row = { ...row, sign_public_key: signing.server.signPublicKey }
          local = { ...local, ...signing.local }
        }
      } catch (e) {
        if (e?.status !== undefined) throw e // server error (e.g. migration missing), not a wrong password
        // Password was reset since the keys were made: old messages can't be decrypted
        resetKeys = true
      }
    } else {
      resetKeys = !!row.public_key
    }

    if (!local) {
      const identity = await createIdentity(password)
      await api.setIdentity(res.user.id, identity.server)
      row = { ...row, public_key: identity.server.publicKey, sign_public_key: identity.server.signPublicKey }
      local = identity.local
    }

    const profile = normalizeProfile(row)
    const sessionUser = { id: res.user.id, email: res.user.email, isVerified: res.user.isVerified }
    setSession(tokens)
    // Refresh token persisted with the keys; the access token stays in memory only
    await saveAuth({ user: sessionUser, keys: local, refreshToken: tokens.refreshToken })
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
      const res = await api.verifyOtp(email, otp)
      const tokens = readSession(res)
      if (tokens.accessToken) setSession(tokens)
      const auth = await getAuth()
      if (auth) {
        await saveAuth({
          ...auth,
          user: { ...auth.user, isVerified: true },
          refreshToken: tokens.refreshToken || auth.refreshToken,
        })
      }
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
        signPublicKey: user.signPublicKey,
      }
      await saveProfile(profile)
      setUser((u) => ({ ...u, ...profile }))
      return { success: true }
    } catch (e) {
      return { success: false, error: e.message }
    }
  }, [user])

  // Refresh token rejected (expired/revoked): sign out and ask for a fresh login
  useEffect(() => {
    onSessionExpired(() => {
      wipeLocalChatData().finally(() => {
        setKeys(null)
        setUser(null)
        setNotice('Your session expired. Please sign in again.')
      })
    })
    return () => onSessionExpired(null)
  }, [])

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
