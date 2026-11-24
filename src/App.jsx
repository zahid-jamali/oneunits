import { Routes, Route, Navigate, useLocation } from 'react-router-dom'
import { usePrivacy } from './context/PrivacyContext'
import { useAuth } from './context/AuthContext'
import PaintApp from './pages/PaintApp'
import Login from './pages/Login'
import Signup from './pages/Signup'
import ForgotPassword from './pages/ForgotPassword'
import OTPVerify from './pages/OTPVerify'
import ChatList from './pages/ChatList'
import ChatScreen from './pages/ChatScreen'
import Profile from './pages/Profile'
import Settings from './pages/Settings'
import SecretEntry from './components/SecretEntry'
import ErrorBoundary from './components/ErrorBoundary'

function Splash() {
  return (
    <div className="h-full bg-paint-bg flex items-center justify-center">
      <img src="/brand/mark.png" alt="oneUnit" className="h-16 w-auto animate-pulse-soft" />
    </div>
  )
}

// Chat pages: only for signed-in users; everyone else goes back to the paint app
function ProtectedRoute({ children }) {
  const { isAuthenticated, loading, user } = useAuth()
  const { unlocked } = usePrivacy()
  if (!unlocked) return <Navigate to="/" replace />
  if (loading) return <Splash />
  if (!isAuthenticated) return <Navigate to="/" replace />
  if (user.isVerified === false) return <Navigate to="/verify-otp" state={{ email: user.email }} replace />
  return children
}

// Auth pages: signed-in users skip straight to chats
function PublicRoute({ children }) {
  const { isAuthenticated, loading, user } = useAuth()
  const { unlocked } = usePrivacy()
  const location = useLocation()
  if (!unlocked) return <Navigate to="/" replace />
  if (loading) return <Splash />
  if (location.pathname === '/verify-otp') {
    return isAuthenticated && user.isVerified === false ? children : <Navigate to={isAuthenticated ? '/chats' : '/login'} replace />
  }
  if (isAuthenticated) return <Navigate to={user.isVerified === false ? '/verify-otp' : '/chats'} replace />
  return children
}

export default function App() {
  return (
    <ErrorBoundary>
      <div className="h-full bg-paint-bg">
        <Routes>
          {/* Paint App - public face, always available */}
          <Route path="/" element={<PaintApp />} />

          {/* Secret entry (reached via triple-tap in the top-right corner) */}
          <Route path="/secret" element={<SecretEntry />} />

          {/* Auth */}
          <Route path="/login" element={<PublicRoute><Login /></PublicRoute>} />
          <Route path="/signup" element={<PublicRoute><Signup /></PublicRoute>} />
          <Route path="/forgot-password" element={<PublicRoute><ForgotPassword /></PublicRoute>} />
          <Route path="/verify-otp" element={<PublicRoute><OTPVerify /></PublicRoute>} />

          {/* Chat */}
          <Route path="/chats" element={<ProtectedRoute><ChatList /></ProtectedRoute>} />
          <Route path="/chat/:userId" element={<ProtectedRoute><ChatScreen /></ProtectedRoute>} />
          <Route path="/profile" element={<ProtectedRoute><Profile /></ProtectedRoute>} />
          <Route path="/settings" element={<ProtectedRoute><Settings /></ProtectedRoute>} />

          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>
    </ErrorBoundary>
  )
}
