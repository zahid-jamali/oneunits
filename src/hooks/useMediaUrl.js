import { useEffect, useState } from 'react'
import { api, objectIdFromRef } from '../services/api'

/**
 * Turns a stored media reference into something an <img> can load.
 * - "zxobj:<id>" (private bucket): asks Zinprex for a short-lived download link.
 * - a legacy https URL: returned as is.
 * Returns null while loading or if the file can't be resolved.
 */
export default function useMediaUrl(ref) {
  const direct = ref && !objectIdFromRef(ref) ? ref : null
  const [url, setUrl] = useState(direct)

  useEffect(() => {
    if (!ref) { setUrl(null); return undefined }
    if (!objectIdFromRef(ref)) { setUrl(ref); return undefined }
    let cancelled = false
    setUrl(null)
    api.resolveMedia(ref).then((u) => { if (!cancelled) setUrl(u) }).catch(() => { if (!cancelled) setUrl(null) })
    return () => { cancelled = true }
  }, [ref])

  return url
}
