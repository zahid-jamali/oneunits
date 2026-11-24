import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import { usePrivacy } from '../context/PrivacyContext'

export default function SecretEntry() {
  const { isAuthenticated, loading } = useAuth()
  const { unlocked } = usePrivacy()
  if (!unlocked) return <Navigate to="/" replace />
  if (loading) return <div className="h-full bg-paint-bg" />
  return <Navigate to={isAuthenticated ? '/chats' : '/login'} replace />
}
