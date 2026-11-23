import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import Brand from '../components/Brand'

export default function Signup() {
  const navigate = useNavigate()
  const { signup, error: authError } = useAuth()
  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const handleSubmit = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)

    const res = await signup(email, password, displayName)
    if (res.success) {
      if (res.needsOtp) {
        navigate('/verify-otp', { state: { email }, replace: true })
      } else {
        navigate('/chats', { replace: true })
      }
    } else {
      setError(res.error || 'Signup failed')
    }
    setLoading(false)
  }

  return (
    <div className="h-full overflow-y-auto bg-paint-bg flex items-center justify-center p-4">
      <div className="w-full max-w-md animate-slide-up">
        {/* App Title */}
        <div className="text-center mb-8">
          <Brand subtitle={<>Create your account</>} />
        </div>

        {/* Signup Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {(error || authError) && (
            <div className="bg-paint-secondary/10 border border-paint-secondary/30 text-paint-secondary px-4 py-3 rounded-lg text-sm animate-fade-in">
              {error || authError}
            </div>
          )}

          <div>
            <label htmlFor="displayName" className="block text-sm font-medium text-paint-textMuted mb-1.5">
              Display Name
            </label>
            <input
              id="displayName"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              className="auth-input"
              placeholder="Your name"
              autoComplete="name"
              required
              disabled={loading}
            />
          </div>

          <div>
            <label htmlFor="email" className="block text-sm font-medium text-paint-textMuted mb-1.5">
              Email
            </label>
            <input
              id="email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="auth-input"
              placeholder="you@example.com"
              autoComplete="email"
              required
              disabled={loading}
            />
          </div>

          <div>
            <label htmlFor="password" className="block text-sm font-medium text-paint-textMuted mb-1.5">
              Password
            </label>
            <input
              id="password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="auth-input"
              placeholder="•••••••• (min 8 chars)"
              autoComplete="new-password"
              required
              minLength={8}
              disabled={loading}
            />
          </div>

          <button
            type="submit"
            className="auth-btn-primary mt-2"
            disabled={loading}
          >
            {loading ? 'Creating account...' : 'Create Account'}
          </button>
        </form>

        {/* Login Link */}
        <p className="text-center text-paint-textMuted mt-6 text-sm">
          Already have an account?{' '}
          <Link to="/login" className="text-paint-primary hover:text-paint-primaryHover font-medium">
            Sign in
          </Link>
        </p>

        {/* Back to Paint */}
        <button
          onClick={() => navigate('/', { replace: true })}
          className="w-full mt-4 auth-btn-secondary"
        >
          Back to Paint
        </button>
      </div>
    </div>
  )
}