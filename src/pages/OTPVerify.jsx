import { useState, useEffect } from 'react'
import { useNavigate, useLocation } from 'react-router-dom'
import { useAuth } from '../context/AuthContext'
import Brand from '../components/Brand'

export default function OTPVerify() {
  const navigate = useNavigate()
  const location = useLocation()
  const { verifyOtp, logout, user, error: authError } = useAuth()
  const [otp, setOtp] = useState('')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [resendTimer, setResendTimer] = useState(0)
  const email = location.state?.email || user?.email || ''

  // Auto-focus first input
  useEffect(() => {
    const input = document.getElementById('otp-0')
    input?.focus()
  }, [])

  // Resend timer
  useEffect(() => {
    if (resendTimer > 0) {
      const timer = setInterval(() => {
        setResendTimer(prev => prev - 1)
      }, 1000)
      return () => clearInterval(timer)
    }
  }, [resendTimer])

  const handleOtpChange = (e, index) => {
    const value = e.target.value.replace(/\D/g, '').slice(-1)
    const chars = otp.padEnd(6, ' ').split('')
    chars[index] = value || ' '
    setOtp(chars.join('').trimEnd())
    if (value) {
      // Focus next input
      const nextInput = document.getElementById(`otp-${index + 1}`)
      nextInput?.focus()
    }
  }

  const handleKeyDown = (e, index) => {
    if (e.key === 'Backspace' && !otp[index] && index > 0) {
      const prevInput = document.getElementById(`otp-${index - 1}`)
      prevInput?.focus()
    }
  }

  const handlePaste = (e) => {
    e.preventDefault()
    const pasted = e.clipboardData.getData('text').replace(/\D/g, '').slice(0, 6)
    setOtp(pasted.padEnd(6, ''))
    // Focus last empty or last input
    const inputs = document.querySelectorAll('[id^="otp-"]')
    for (let i = 0; i < pasted.length && i < inputs.length; i++) {
      inputs[i].value = pasted[i]
    }
    const lastInput = inputs[Math.min(pasted.length, 5)]
    lastInput?.focus()
  }

  const handleSubmit = async (e) => {
    e.preventDefault()
    if (!/^\d{6}$/.test(otp)) return

    setError('')
    setLoading(true)

    const res = await verifyOtp(email, otp)
    if (res.success) {
      navigate('/chats', { replace: true })
    } else {
      setError(res.error || 'Invalid code')
      setOtp('')
      document.getElementById('otp-0')?.focus()
    }
    setLoading(false)
  }

  const handleResend = async () => {
    // Zinprex has no documented resend endpoint; signing in again triggers a new code.
    setResendTimer(60)
    setError('To get a new code, go back and sign in again.')
  }

  return (
    <div className="h-full overflow-y-auto bg-paint-bg flex items-center justify-center p-4">
      <div className="w-full max-w-md animate-slide-up">
        {/* App Title */}
        <div className="text-center mb-8">
          <Brand subtitle={<>Enter the 6-digit code sent to <strong>{email}</strong></>} />
        </div>

        {/* OTP Form */}
        <form onSubmit={handleSubmit} className="space-y-4">
          {(error || authError) && (
            <div className="bg-paint-secondary/10 border border-paint-secondary/30 text-paint-secondary px-4 py-3 rounded-lg text-sm animate-fade-in">
              {error || authError}
            </div>
          )}

          <div className="flex justify-center gap-2" onPaste={handlePaste}>
            {[0, 1, 2, 3, 4, 5].map((i) => (
              <input
                key={i}
                id={`otp-${i}`}
                type="text"
                inputMode="numeric"
                pattern="[0-9]*"
                maxLength={1}
                value={(otp[i] || '').trim()}
                onChange={(e) => handleOtpChange(e, i)}
                onKeyDown={(e) => handleKeyDown(e, i)}
                className="w-10 h-12 text-center text-2xl font-bold
                           bg-paint-surface border-2 border-paint-border
                           text-paint-text rounded-lg
                           focus:outline-none focus:ring-2 focus:ring-paint-primary focus:border-transparent
                           transition-all duration-150"
                disabled={loading}
                autoComplete="one-time-code"
              />
            ))}
          </div>

          <button
            type="submit"
            className="auth-btn-primary mt-2"
            disabled={loading || !/^\d{6}$/.test(otp)}
          >
            {loading ? 'Verifying...' : 'Verify'}
          </button>

          <div className="text-center text-sm text-paint-textMuted">
            {resendTimer > 0 ? (
              <span>Resend code in {resendTimer}s</span>
            ) : (
              <button
                type="button"
                onClick={handleResend}
                className="text-paint-primary hover:text-paint-primaryHover font-medium"
              >
                Resend code
              </button>
            )}
          </div>
        </form>

        {/* Back to Login */}
        <button
          onClick={async () => { await logout(); navigate('/login', { replace: true }) }}
          className="w-full mt-4 auth-btn-secondary"
        >
          Back to Sign In
        </button>
      </div>
    </div>
  )
}