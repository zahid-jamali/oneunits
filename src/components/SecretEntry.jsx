import { Navigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'

export default function SecretEntry() {
  const { isAuthenticated, loading } = useAuth()
  if (loading) return <div className="h-full bg-paint-bg" />
  return <Navigate to={isAuthenticated ? '/chats' : '/login'} replace />
}
