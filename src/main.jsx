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