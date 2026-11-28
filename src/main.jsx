import React from 'react'
import ReactDOM from 'react-dom/client'
import { BrowserRouter } from 'react-router-dom'
import App from './App'
import { AuthProvider } from './context/AuthContext'
import { PaintProvider } from './context/PaintContext'
import { ChatProvider } from './context/ChatContext'
import { PrivacyProvider } from './context/PrivacyContext'
import './index.css'

// In development, remove any service worker left over from a production build
// (a stale SW can serve an old cached bundle and show a blank page).
if (import.meta.env.DEV && 'serviceWorker' in navigator) {
  navigator.serviceWorker.getRegistrations().then((regs) => regs.forEach((r) => r.unregister()))
}

// Production: register this build's service worker (versioned file name, see vite.config.js).
// Registering a new script URL replaces any older worker for the same scope.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  import('virtual:pwa-register').then(({ registerSW }) => registerSW({ immediate: true })).catch(() => {})
}

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <BrowserRouter>
      <AuthProvider>
        <PrivacyProvider>
        <PaintProvider>
          <ChatProvider>
            <App />
          </ChatProvider>
        </PaintProvider>
        </PrivacyProvider>
      </AuthProvider>
    </BrowserRouter>
  </React.StrictMode>
)