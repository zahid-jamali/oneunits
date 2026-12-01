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

/**
 * Pulls the token fields out of a Zinprex auth response. Login/signup return
 * { session: { accessToken, refreshToken, expiresIn } }; the refresh response is not
 * documented, so the common wrappers (session, data, data.session, tokens) are accepted.
 */
export function readSession(res) {
  const candidates = [res?.session, res?.data?.session, res?.tokens, res?.data?.tokens, res?.data, res]
  const s = candidates.find((c) => c && typeof c === 'object' && (c.accessToken || c.access_token || c.token)) ||
    candidates.find((c) => c && typeof c === 'object' && (c.refreshToken || c.refresh_token)) || {}
  const access = s.accessToken || s.access_token || s.token || null
  const refresh = s.refreshToken || s.refresh_token || null
  const expiresIn = Number(s.expiresIn ?? s.expires_in) || 3600
  return { accessToken: access, refreshToken: refresh, expiresIn }
}

// Field names only (never values), for a diagnostic message
const shapeOf = (o) => (o && typeof o === 'object'
  ? Object.keys(o).map((k) => (o[k] && typeof o[k] === 'object' && !Array.isArray(o[k]) ? `${k}{${Object.keys(o[k]).join(',')}}` : k)).join(', ')
  : typeof o)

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
  refreshBlockedUntil = 0
  lastRefreshError = null
}

async function persistRefreshToken(token) {
  const auth = await getAuth().catch(() => null)
  if (auth && auth.refreshToken !== token) await saveAuth({ ...auth, refreshToken: token })
}

// After a failed refresh (other than an invalid token), don't call the endpoint again for
// a while: retrying in a loop only burns the API rate limit.
const REFRESH_COOLDOWN_MS = 5 * 60 * 1000
let refreshBlockedUntil = 0
let lastRefreshError = null

/** Exchanges the refresh token for a new access token. Only one refresh runs at a time. */
export function refreshSession() {
  if (!refreshToken) return Promise.reject(new Error('No session'))
  if (inflight) return inflight
  if (Date.now() < refreshBlockedUntil) return Promise.reject(lastRefreshError || new Error('Refresh cooling down'))
  const used = refreshToken
  inflight = api.refreshSession(used)
    .then(async (res) => {
      const next = readSession(res)
      if (!next.accessToken) throw new Error(`Unexpected refresh response (fields: ${shapeOf(res)})`)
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
      } else {
        refreshBlockedUntil = Date.now() + REFRESH_COOLDOWN_MS
        lastRefreshError = e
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
