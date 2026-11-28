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
 * @param {(opts?:{force?:boolean}) => Promise<string>} o.getToken  returns a valid access token
 * @param {(e:{event:string,payload:any,sender:any}) => void} o.onEvent  only events on our own channel
 * @param {(connected:boolean) => void} o.onStatus
 */
export function startRealtime({ userId, getToken, onEvent, onStatus }) {
  const channel = `user:${userId}`
  let socket = null
  let stopped = false
  let attempt = 0
  let authFailures = 0
  let reconnectTimer = null
  let pingTimer = null
  let forceRefresh = false

  const setStatus = (v) => { try { onStatus?.(v) } catch { /* ignore */ } }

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

  const handleAuthFailure = () => {
    cleanupSocket()
    setStatus(false)
    authFailures += 1
    if (authFailures > MAX_AUTH_RETRIES) {
      scheduleReconnect(BACKOFF_MAX) // keep trying slowly; polling covers the gap
      return
    }
    forceRefresh = true
    scheduleReconnect(0)
  }

  async function connect() {
    if (stopped) return
    cleanupSocket()
    if (!navigator.onLine) return scheduleReconnect(backoff())

    let token
    try {
      token = await getToken({ force: forceRefresh })
      forceRefresh = false
    } catch (e) {
      // Refresh token rejected: the session layer signs the user out. Otherwise retry later.
      if (e?.status === 401 || e?.status === 400) return
      return scheduleReconnect(backoff())
    }
    if (stopped) return

    let ws
    try {
      ws = new WebSocket(WS_ENDPOINT)
    } catch {
      return scheduleReconnect(backoff())
    }
    socket = ws
    const send = (msg) => { if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(msg)) }

    ws.onopen = () => {
      send({ type: 'auth', token, databaseId: DATABASE_ID })
      pingTimer = setInterval(() => send({ type: 'ping' }), PING_MS)
    }

    ws.onmessage = (evt) => {
      let data
      try { data = JSON.parse(evt.data) } catch { return }
      if (!data || typeof data !== 'object') return
      switch (data.type) {
        case 'authenticated':
          send({ type: 'subscribe', channel })
          return
        case 'subscribed':
          if (data.channel === channel) {
            attempt = 0
            authFailures = 0
            setStatus(true)
          }
          return
        case 'error':
          if (data.code === 'AUTH_FAILED' || data.code === 'TOKEN_EXPIRED') handleAuthFailure()
          return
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
      setStatus(false)
      if (stopped) return
      if (e.code === 4001) return handleAuthFailure()
      scheduleReconnect(backoff())
    }

    ws.onerror = () => { /* onclose follows */ }
  }

  const onOnline = () => { if (!socket) { attempt = 0; scheduleReconnect(0) } }
  window.addEventListener('online', onOnline)

  connect()

  return function stop() {
    stopped = true
    clearTimeout(reconnectTimer)
    window.removeEventListener('online', onOnline)
    cleanupSocket()
    setStatus(false)
  }
}
