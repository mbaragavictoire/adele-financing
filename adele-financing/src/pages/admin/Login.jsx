import { useState, useEffect } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router-dom'
import { useAuth } from '../../admin/AuthContext.jsx'
import { api } from '../../admin/api.js'
import LanguageSelector from '../../components/LanguageSelector'
import { useI18n } from '../../i18n/index.jsx'
import logo from '../../assets/adele-logo-hd.jpg'
import '../../admin/admin.css'

function AdminLogin() {
  const { login, error } = useAuth()
  const { t } = useI18n()
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()

  const [email, setEmail] = useState('')
  const [password, setPassword] = useState('')
  const [show, setShow] = useState(false)
  const [loading, setLoading] = useState(false)
  const [localError, setLocalError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')

  // Password reset flow
  const [forgot, setForgot] = useState(false)
  const [resetEmail, setResetEmail] = useState('')
  const [resetToken, setResetToken] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmPassword, setConfirmPassword] = useState('')

  useEffect(() => {
    const token = searchParams.get('reset_token')
    if (token) {
      setResetToken(token)
    }
  }, [searchParams])

  async function handleSubmit(e) {
    e.preventDefault()
    setLoading(true)
    setLocalError('')
    setSuccessMsg('')
    try {
      await login(email.trim(), password)
      navigate('/admin/dashboard', { replace: true })
    } catch (err) {
      setLocalError(err.message)
    } finally {
      setLoading(false)
    }
  }

  async function handleRequestReset(e) {
    e.preventDefault()
    setLoading(true)
    setLocalError('')
    setSuccessMsg('')
    try {
      const res = await api('/auth/forgot-password', {
        method: 'POST',
        body: { email: resetEmail.trim() },
      })
      setSuccessMsg(res.message || 'If an account exists, recovery instructions have been sent.')
      setForgot(false)
    } catch (err) {
      setLocalError(err.message)
    } finally {
      setLoading(false)
    }
  }

  async function handleCompleteReset(e) {
    e.preventDefault()
    if (newPassword !== confirmPassword) {
      setLocalError('Passwords do not match.')
      return
    }
    if (newPassword.length < 12) {
      setLocalError('Password must be at least 12 characters.')
      return
    }

    setLoading(true)
    setLocalError('')
    setSuccessMsg('')
    try {
      const res = await api('/auth/reset-password', {
        method: 'POST',
        body: { token: resetToken, new_password: newPassword },
      })
      setSuccessMsg(res.message || 'Password reset successfully! Please sign in.')
      setResetToken('')
      navigate('/admin/login', { replace: true })
    } catch (err) {
      setLocalError(err.message)
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="admin-login-page">
      <div className="admin-login-lang">
        <LanguageSelector variant="admin" />
      </div>
      <div className="admin-login-card">
        <div className="admin-login-logo-wrap">
          <img src={logo} alt="ADELE Financing" />
        </div>
        <h1 className="admin-login-title" style={{ fontSize: 22 }}>
          {resetToken ? 'Set New Password' : t('login.title')}
        </h1>
        <p className="admin-login-sub">
          {resetToken ? 'Enter your new secure password below' : t('login.subtitle')}
        </p>

        {(error || localError) && (
          <div className="admin-login-alert" style={{ background: '#fef2f2', color: '#991b1b', borderColor: '#fca5a5' }}>
            {localError || error}
          </div>
        )}

        {successMsg && (
          <div className="admin-login-alert" style={{ background: '#f0fdf4', color: '#166534', borderColor: '#86efac' }}>
            {successMsg}
          </div>
        )}

        {resetToken ? (
          <form onSubmit={handleCompleteReset}>
            <div className="admin-form-group">
              <label htmlFor="new-password">New Password (min 12 characters)</label>
              <input
                id="new-password"
                type="password"
                className="admin-input"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                placeholder="Enter new password"
                required
                minLength={12}
              />
            </div>
            <div className="admin-form-group">
              <label htmlFor="confirm-password">Confirm Password</label>
              <input
                id="confirm-password"
                type="password"
                className="admin-input"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder="Re-enter new password"
                required
                minLength={12}
              />
            </div>
            <button type="submit" className="admin-login-btn" disabled={loading}>
              {loading ? 'Updating Password...' : 'Save New Password'}
            </button>
            <div className="admin-login-link" style={{ marginTop: 12 }}>
              <button
                type="button"
                onClick={() => {
                  setResetToken('')
                  navigate('/admin/login', { replace: true })
                }}
              >
                Back to Sign In
              </button>
            </div>
          </form>
        ) : forgot ? (
          <div>
            <div className="admin-alert admin-alert-info" style={{ marginBottom: 16 }}>
              Enter your registered staff email address to receive password recovery instructions.
            </div>
            <form onSubmit={handleRequestReset}>
              <div className="admin-form-group">
                <label htmlFor="reset-email">{t('login.email')}</label>
                <input
                  id="reset-email"
                  type="email"
                  className="admin-input"
                  placeholder={t('login.enterEmail')}
                  value={resetEmail}
                  onChange={(e) => setResetEmail(e.target.value)}
                  required
                />
              </div>
              <button type="submit" className="admin-login-btn" disabled={loading}>
                {loading ? 'Sending Request...' : t('login.requestReset')}
              </button>
            </form>
            <div className="admin-login-link" style={{ marginTop: 12 }}>
              <button
                type="button"
                onClick={() => {
                  setForgot(false)
                  setLocalError('')
                }}
              >
                {t('login.backToLogin')}
              </button>
            </div>
          </div>
        ) : (
          <form onSubmit={handleSubmit} noValidate>
            <div className="admin-form-group">
              <label htmlFor="login-email">{t('login.emailOrUsername')}</label>
              <input
                id="login-email"
                type="email"
                className="admin-input"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t('login.enterEmail')}
                required
                autoComplete="email"
              />
            </div>

            <div className="admin-form-group">
              <label htmlFor="login-password">{t('login.password')}</label>
              <div className="password-wrap">
                <input
                  id="login-password"
                  type={show ? 'text' : 'password'}
                  className="admin-input"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder={t('login.enterPassword')}
                  required
                  autoComplete="current-password"
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShow((s) => !s)}
                  aria-label={show ? t('login.hide') : t('login.show')}
                >
                  {show ? t('login.hide') : t('login.show')}
                </button>
              </div>
            </div>

            <div className="admin-login-link">
              <button type="button" onClick={() => setForgot(true)}>
                {t('login.forgot')}
              </button>
            </div>

            <button type="submit" className="admin-login-btn" disabled={loading}>
              {loading ? t('login.signingIn') : t('login.login')}
            </button>
          </form>
        )}

        <Link to="/" className="admin-login-back">
          {t('login.backToSite')}
        </Link>
      </div>
    </div>
  )
}

export default AdminLogin
