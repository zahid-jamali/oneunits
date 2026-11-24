import { createContext, useContext, useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { useNavigate } from 'react-router-dom'

// The "unlocked" flag lives ONLY in memory. It is set by the secret gesture and
// cleared whenever the app leaves the screen. Because it is never saved anywhere,
// a reload, a closed/reopened tab, a restored PWA, a typed URL or the Back button
// always lands on the paint canvas until the gesture is done again.
const PrivacyContext = createContext(null)

export function PrivacyProvider({ children }) {
  const navigate = useNavigate()
  const [unlocked, setUnlocked] = useState(false)
  const pickerRef = useRef(false) // true while the OS file/camera picker is open

  const lock = useCallback(() => {
    setUnlocked(false)
    navigate('/', { replace: true })
  }, [navigate])

  const unlock = useCallback(() => setUnlocked(true), [])

  // Opening the photo picker hides the page on phones; don't treat that as leaving
  const openFilePicker = useCallback((input) => {
    if (!input) return
    pickerRef.current = true
    input.click()
  }, [])

  useEffect(() => {
    const onVisibility = () => {
      if (document.hidden) {
        if (pickerRef.current) return
        // Home button, app switcher, screen off, other tab: lock immediately
        document.body.classList.add('privacy-blur')
        lock()
      } else {
        pickerRef.current = false
        // Wait a frame so the paint screen is painted before un-blurring
        const unblur = () => document.body.classList.remove('privacy-blur')
        requestAnimationFrame(unblur)
        setTimeout(unblur, 150) // fallback if animation frames are throttled
      }
    }
    const onPageHide = () => { if (!pickerRef.current) lock() }
    // Page restored from the back/forward cache (e.g. reopening a closed tab)
    const onPageShow = (e) => { if (e.persisted) lock() }

    document.addEventListener('visibilitychange', onVisibility)
    window.addEventListener('pagehide', onPageHide)
    window.addEventListener('pageshow', onPageShow)
    return () => {
      document.removeEventListener('visibilitychange', onVisibility)
      window.removeEventListener('pagehide', onPageHide)
      window.removeEventListener('pageshow', onPageShow)
    }
  }, [lock])

  const value = useMemo(() => ({ unlocked, unlock, lock, openFilePicker }), [unlocked, unlock, lock, openFilePicker])
  return <PrivacyContext.Provider value={value}>{children}</PrivacyContext.Provider>
}

export function usePrivacy() {
  const ctx = useContext(PrivacyContext)
  if (!ctx) throw new Error('usePrivacy must be used within PrivacyProvider')
  return ctx
}
