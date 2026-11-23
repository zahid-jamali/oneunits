import { useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import Brand from '../components/Brand'

export default function ForgotPassword() {
  const navigate = useNavigate()
  const { forgotPassword, resetPassword } = useAuth()
  const [step, setStep] = useState('email') // email | reset | done
  const [email, setEmail] = useState('')
  const [otp, setOtp] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)

  const sendCode = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    const res = await forgotPassword(email)
    setLoading(false)
    if (res.success) setStep('reset')
    else setError(res.error || 'Failed to send reset code')
  }

  const doReset = async (e) => {
    e.preventDefault()
    setError('')
    setLoading(true)
    const res = await resetPassword(email, otp.trim(), password)
    setLoading(false)
    if (res.success) setStep('done')
    else setError(res.error || 'Could not reset password')
  }

  return (
    <div className="h-full overflow-y-auto bg-paint-bg flex items-center justify-center p-4">
      <div className="w-full max-w-md animate-slide-up">
        <div className="text-center mb-8">
          <Brand subtitle={<>
            {step === 'email' && 'Reset your password'}
            {step === 'reset' && <>Enter the code sent to <strong>{email}</strong></>}
            {step === 'done' && 'Password updated'}
          </>} />
        </div>

        {error && (
          <div className="mb-4 bg-paint-secondary/10 border border-paint-secondary/30 text-paint-secondary px-4 py-3 rounded-lg text-sm animate-fade-in">
            {error}
          </div>
        )}

        {step === 'email' && (
          <form onSubmit={sendCode} className="space-y-4">
            <div>
              <label htmlFor="email" className="block text-sm font-medium text-paint-textMuted mb-1.5">Email</label>
              <input id="email" type="email" value={email} onChange={(e) => setEmail(e.target.value)}
                className="auth-input" placeholder="you@example.com" autoComplete="email" required disabled={loading} />
            </div>
            <button type="submit" className="auth-btn-primary" disabled={loading}>
              {loading ? 'Sending...' : 'Send Reset Code'}
            </button>
          </form>
        )}

        {step === 'reset' && (
          <form onSubmit={doReset} className="space-y-4">
            <div>
              <label htmlFor="otp" className="block text-sm font-medium text-paint-textMuted mb-1.5">6-digit code</label>
              <input id="otp" inputMode="numeric" maxLength={6} value={otp}
                onChange={(e) => setOtp(e.target.value.replace(/\D/g, ''))}
                className="auth-input tracking-[0.5em] text-center text-lg" placeholder="------" required disabled={loading} />
            </div>
            <div>
              <label htmlFor="password" className="block text-sm font-medium text-paint-textMuted mb-1.5">New password</label>
              <input id="password" type="password" value={password} onChange={(e) => setPassword(e.target.value)}
                className="auth-input" placeholder="min 8 characters" minLength={8} autoComplete="new-password" required disabled={loading} />
            </div>
            <button type="submit" className="auth-btn-primary" disabled={loading || otp.length !== 6}>
              {loading ? 'Updating...' : 'Update Password'}
            </button>
          </form>
        )}

        {step === 'done' && (
          <div className="text-center space-y-4">
            <p className="text-paint-text">You can now sign in with your new password.</p>
            <Link to="/login" className="auth-btn-primary block">Sign In</Link>
          </div>
        )}

        <div className="mt-6 space-y-3">
          {step !== 'done' && (
            <Link to="/login" className="block text-center text-paint-primary hover:text-paint-primaryHover font-medium">
              Back to Sign In
            </Link>
          )}
          <button onClick={() => navigate('/', { replace: true })} className="w-full auth-btn-secondary">
            Back to Paint
          </button>
        </div>
      </div>
    </div>
  )
}
