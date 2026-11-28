// End-user session tokens.
// - The access token lives ONLY in memory (this module) and is never logged.
// - The refresh token is persisted in IndexedDB (inside the auth record) so the
//   session survives a reload; it is wiped on logout together with the chat data.
import { api } from './api'
import { getAuth, saveAuth } from './db'

let accessToken = null
let expiresAt = 0
let refreshToken = null
let inflight = null
let onExpired = null

const EARLY_REFRESH_MS = 60 * 1000

/** Pulls the token fields out of a Zinprex auth response ({ session: {...} }). */
export function readSession(res) {
  const s = res?.session || res?.data?.session || res || {}
  const access = s.accessToken || s.access_token || null
  const refresh = s.refreshToken || s.refresh_token || null
  const expiresIn = Number(s.expiresIn ?? s.expires_in) || 3600
  return { accessToken: access, refreshToken: refresh, expiresIn }
}

export function setSession({ accessToken: access, refreshToken: refresh, expiresIn = 3600 }) {
  if (access) {
    accessToken = access
    expiresAt = Date.now() + expiresIn * 1000
  }
  if (refresh) refreshToken = refresh
}

export function getRefreshToken() {
  return refreshToken
}

export function hasSession() {
  return !!refreshToken
}

/** Called when the refresh token is rejected: the user must sign in again. */
export function onSessionExpired(cb) {
  onExpired = cb
}

export function clearSession() {
  accessToken = null
  expiresAt = 0
  refreshToken = null
  inflight = null
}

async function persistRefreshToken(token) {
  const auth = await getAuth().catch(() => null)
  if (auth && auth.refreshToken !== token) await saveAuth({ ...auth, refreshToken: token })
}

/** Exchanges the refresh token for a new access token. Only one refresh runs at a time. */
export function refreshSession() {
  if (!refreshToken) return Promise.reject(new Error('No session'))
  if (inflight) return inflight
  const used = refreshToken
  inflight = api.refreshSession(used)
    .then(async (res) => {
      const next = readSession(res)
      if (!next.accessToken) throw new Error('Unexpected refresh response')
      if (refreshToken !== used) return accessToken // logged out / replaced meanwhile
      setSession(next)
      if (next.refreshToken && next.refreshToken !== used) await persistRefreshToken(next.refreshToken)
      return accessToken
    })
    .catch((e) => {
      // 400/401: the refresh token is invalid or expired. Network errors keep the session.
      if (e?.status === 401 || e?.status === 400) {
        clearSession()
        onExpired?.()
      }
      throw e
    })
    .finally(() => { inflight = null })
  return inflight
}

/** Returns a valid access token, refreshing it shortly before it expires. */
export async function getAccessToken({ force = false } = {}) {
  if (!force && accessToken && Date.now() < expiresAt - EARLY_REFRESH_MS) return accessToken
  return refreshSession()
}
