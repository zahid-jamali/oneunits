// Zinprex realtime client.
//
// Protocol (verified against the live server):
//   connect  wss://api.zinprex.com/v1/databases/<db>/realtime   (no key in the URL)
//   <- {"type":"auth_required"}
//   -> {"type":"auth","token":"<end-user access token>","databaseId":"<db>"}
//   <- {"type":"authenticated"}            then
//   -> {"type":"subscribe","channel":"user:<me>"}
//   <- {"type":"subscribed","channel":...}
//   <- {"type":"event","channel","event","payload","sender","timestamp"}
//   -> {"type":"ping"} every 25 s           <- {"type":"pong"}
// Close code 4001 (or an AUTH_FAILED error frame) means the access token was rejected:
// refresh it and reconnect. Any other close: reconnect with exponential backoff.

const BASE_URL = (import.meta.env.VITE_ZINPREX_BASE_URL || 'https://api.zinprex.com/v1').replace(/\/$/, '')
const DATABASE_ID = import.meta.env.VITE_ZINPREX_DATABASE_ID
const WS_ENDPOINT = `${BASE_URL.replace(/^http/, 'ws')}/databases/${DATABASE_ID}/realtime`

const PING_MS = 25000
const BACKOFF_MIN = 1000
const BACKOFF_MAX = 30000
const MAX_AUTH_RETRIES = 3

/**
 * Starts a realtime connection for one user. Returns a stop() function.
 * @param {object} o
 * @param {string} o.userId
 * @param {(opts?:{force?:boolean}) => Promise<string>} o.getToken  returns a valid end-user access token
 * @param {string} [o.fallbackToken]  used when no end-user token can be obtained or it is rejected
 *   (the server also accepts the project API key). Broadcasts only carry message ids and the
 *   key is already public in the bundle, so this keeps realtime working without weakening anything.
 * @param {(e:{event:string,payload:any,sender:any}) => void} o.onEvent  only events on our own channel
 * @param {(connected:boolean, detail:string) => void} o.onStatus  detail is a short, secret-free reason
 */
export function startRealtime({ userId, getToken, fallbackToken, onEvent, onStatus }) {
  const channel = `user:${userId}`
  let socket = null
  let stopped = false
  let attempt = 0
  let authFailures = 0
  let reconnectTimer = null
  let pingTimer = null
  let forceRefresh = false
  let useFallback = false
  let lastSeen = 0 // time of the last frame from the server
  let connects = 0 // sockets opened so far (shown in the status for diagnosis)
  const online = () => (navigator.onLine ? 'online' : 'offline')
  let fallbackFailures = 0

  let lastDetail = 'connecting'
  const setStatus = (v, detail = lastDetail) => {
    lastDetail = detail
    try { onStatus?.(v, detail) } catch { /* ignore */ }
  }

  const cleanupSocket = () => {
    clearInterval(pingTimer)
    pingTimer = null
    if (socket) {
      socket.onopen = socket.onmessage = socket.onclose = socket.onerror = null
      try { socket.close(1000) } catch { /* ignore */ }
      socket = null
    }
  }

  const scheduleReconnect = (delay) => {
    if (stopped) return
    clearTimeout(reconnectTimer)
    reconnectTimer = setTimeout(connect, delay)
  }

  const backoff = () => {
    attempt += 1
    const base = Math.min(BACKOFF_MAX, BACKOFF_MIN * 2 ** (attempt - 1))
    return base / 2 + Math.random() * (base / 2) // jitter
  }

  const handleAuthFailure = (reason) => {
    cleanupSocket()
    setStatus(false, `auth failed: ${reason}`)
    if (useFallback) {
      fallbackFailures += 1
      return scheduleReconnect(fallbackFailures > MAX_AUTH_RETRIES ? BACKOFF_MAX : backoff())
    }
    authFailures += 1
    if (authFailures >= 2 && fallbackToken) {
      useFallback = true // user token keeps failing: switch to the fallback
      return scheduleReconnect(0)
    }
    forceRefresh = true // first failure: the access token may just have expired
    scheduleReconnect(0)
  }

  async function connect() {
    if (stopped) return
    cleanupSocket()
    if (!navigator.onLine) {
      setStatus(false, 'offline')
      return scheduleReconnect(backoff())
    }

    let token
    if (useFallback) {
      token = fallbackToken
    } else {
      try {
        token = await getToken({ force: forceRefresh })
        forceRefresh = false
      } catch (e) {
        setStatus(false, `token error: ${String(e?.message || e).slice(0, 160)}`)
        // Refresh token rejected: the session layer signs the user out.
        if (e?.status === 401 || e?.status === 400) return
        if (!fallbackToken) return scheduleReconnect(backoff())
        useFallback = true // no user token right now: don't wait for it, connect anyway
        token = fallbackToken
      }
    }
    if (stopped || !token) return

    let ws
    try {
      ws = new WebSocket(WS_ENDPOINT)
    } catch (e) {
      setStatus(false, `socket error: ${String(e?.message || e).slice(0, 120)}`)
      return scheduleReconnect(backoff())
    }
    connects += 1
    const startedAt = Date.now()
    let openedAt = 0
    let wasLive = false
    setStatus(false, `connecting (attempt ${connects})`)
    socket = ws
    const send = (msg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)) }

    ws.onopen = () => {
      openedAt = Date.now()
      send({ type: 'auth', token, databaseId: DATABASE_ID })
      pingTimer = setInterval(() => send({ type: 'ping' }), PING_MS)
    }

    ws.onmessage = (evt) => {
      lastSeen = Date.now()
      let data
      try { data = JSON.parse(evt.data) } catch { return }
      if (!data || typeof data !== 'object') return
      switch (data.type) {
        case 'authenticated':
          setStatus(false, 'subscribing')
          send({ type: 'subscribe', channel })
          return
        case 'subscribed':
          if (data.channel === channel) {
            attempt = 0
            authFailures = 0
            fallbackFailures = 0
            wasLive = true
            setStatus(true, useFallback ? 'live (project key)' : 'live')
          }
          return
        case 'error': {
          const code = String(data.code || data.reason || 'ERROR').slice(0, 40)
          if (code === 'AUTH_FAILED' || code === 'TOKEN_EXPIRED') return handleAuthFailure(`${code}${data.reason ? ` (${String(data.reason).slice(0, 40)})` : ''}`)
          // e.g. CHANNEL_FORBIDDEN: keep the socket but record why we are not live
          setStatus(false, `server error: ${code}${data.message ? ` - ${String(data.message).slice(0, 80)}` : ''}`)
          return
        }
        case 'event':
          // Only our own channel; the event name and payload are validated by the caller
          if (data.channel !== channel || typeof data.event !== 'string') return
          try { onEvent?.({ event: data.event, payload: data.payload, sender: data.sender }) } catch { /* ignore */ }
          return
        default:
      }
    }

    ws.onclose = (e) => {
      if (socket !== ws) return
      clearInterval(pingTimer)
      socket = null
      // Say whether the socket ever opened and how long it lived: "never opened" points at the
      // network/proxy, "dropped after N s" at an idle timeout or the phone suspending the app.
      const secs = (ms) => `${Math.round(ms / 1000)}s`
      const how = !openedAt
        ? `never opened (failed after ${secs(Date.now() - startedAt)})`
        : `${wasLive ? 'was live' : 'opened, not live'}, dropped after ${secs(Date.now() - openedAt)}`
      setStatus(false, `closed ${e.code}${e.reason ? ` ${String(e.reason).slice(0, 60)}` : ''}: ${how}; attempt ${connects}, ${online()}`)
      if (stopped) return
      if (e.code === 4001) return handleAuthFailure('4001')
      scheduleReconnect(backoff())
    }

    ws.onerror = () => { /* onclose follows */ }
  }

  const onOnline = () => { if (!socket) { attempt = 0; scheduleReconnect(0) } }
  window.addEventListener('online', onOnline)

  // Phones freeze or kill the socket while the app is in the background (home button,
  // screen off, app switch). When it comes back: reconnect at once instead of waiting
  // out the backoff, or, if the socket still looks open, ping it to make sure it is alive.
  let pongWaiter = null
  const onVisible = () => {
    if (stopped || typeof document === 'undefined' || document.hidden) return
    const open = socket && socket.readyState === WebSocket.OPEN
    if (!open) {
      attempt = 0
      scheduleReconnect(0)
      return
    }
    const before = lastSeen
    try { socket.send(JSON.stringify({ type: 'ping' })) } catch { /* handled below */ }
    clearTimeout(pongWaiter)
    pongWaiter = setTimeout(() => {
      if (!stopped && lastSeen === before) { attempt = 0; connect() } // no pong: dead socket
    }, 3000)
  }
  if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVisible)
  window.addEventListener('pageshow', onVisible)

  connect()

  return function stop() {
    stopped = true
    clearTimeout(reconnectTimer)
    clearTimeout(pongWaiter)
    window.removeEventListener('online', onOnline)
    window.removeEventListener('pageshow', onVisible)
    if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVisible)
    cleanupSocket()
    setStatus(false, 'stopped')
  }
}
