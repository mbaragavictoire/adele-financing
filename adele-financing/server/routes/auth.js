import { Router } from 'express'
import crypto from 'node:crypto'
import { queryOne, run } from '../db.js'
import { requireAuth } from '../auth.js'
import { hashPassword, hashPasswordSync, verifyPassword } from '../crypto.js'
import { sendPasswordResetEmail } from '../email.js'
import {
  createSession,
  setSessionCookie,
  clearSessionCookie,
  readSessionCookie,
  revokeSession,
  revokeUserSessions,
  sessionPolicy,
} from '../session.js'
import { writeAudit } from '../utils.js'
import {
  loginRateLimit,
  recordLoginAttempt,
  clearLoginFailures,
  clientIp,
} from '../rateLimit.js'

const router = Router()

const GENERIC_AUTH_ERROR = 'Invalid email or password.'

function publicUser(row) {
  return {
    id: row.id,
    full_name: row.full_name,
    email: row.email,
    phone: row.phone,
    role: row.role,
    status: row.status,
    created_at: row.created_at,
  }
}

async function findUserByIdentifier(identifier) {
  return queryOne('SELECT * FROM users WHERE email = ? OR phone = ?', [identifier, identifier])
}

// Static dummy PBKDF2 hash for constant-time comparison when user is not found.
// Pre-computed to avoid executing crypto.randomBytes in global scope during Worker startup.
const DUMMY_HASH = 'pbkdf2$sha256$100000$0123456789abcdef0123456789abcdef$0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef'

router.post('/login', loginRateLimit({ windowMinutes: 15, maxAttempts: 5 }), async (req, res) => {
  try {
    const { email, password } = req.body || {}

    if (!email || !password) {
      return res.status(400).json({ error: 'Email and password are required.' })
    }

    const identifier = String(email).trim()
    const ip = clientIp(req)
    const user = await findUserByIdentifier(identifier)

    const valid = user
      ? await verifyPassword(String(password), user.password_hash)
      : await verifyPassword(String(password), DUMMY_HASH)

    if (!user || !valid || user.status !== 'active') {
      await recordLoginAttempt(identifier, ip, false)
      await writeAudit({
        userId: user?.id ?? null,
        userName: user?.full_name ?? null,
        action: 'LOGIN_FAILED',
        description: `Failed login attempt for ${identifier}`,
      })
      return res.status(401).json({ error: GENERIC_AUTH_ERROR })
    }

    await recordLoginAttempt(identifier, ip, true)
    await clearLoginFailures(identifier, ip)

    const session = await createSession({ userId: user.id, req })
    setSessionCookie(res, session.rawIdentifier)

    await writeAudit({
      userId: user.id,
      userName: user.full_name,
      action: 'LOGIN',
      description: `User logged in${session.evicted.length ? ` (closed ${session.evicted.length} older session(s) to stay within the simultaneous session limit)` : ''}`,
      relatedRecord: `user:${user.id}`,
    })

    res.json({
      user: publicUser(user),
      session: {
        idleMinutes: sessionPolicy().idleMinutes,
        absoluteHours: sessionPolicy().absoluteHours,
        maxSessionsPerUser: sessionPolicy().maxSessionsPerUser,
      },
    })
  } catch (e) {
    if (e.code === 'PASSWORD_CPU_UNAVAILABLE' || e.code === 'PASSWORD_CPU_RPC_ERROR') {
      return res.status(503).json({
        error: 'Authentication security service is temporarily unavailable. Please try again shortly.',
        code: 'AUTH_SERVICE_UNAVAILABLE',
      })
    }
    console.error(e)
    res.status(500).json({ error: 'An unexpected error occurred.' })
  }
})

router.get('/me', requireAuth, async (req, res) => {
  try {
    const row = await queryOne('SELECT * FROM users WHERE id = ?', [req.user.id])
    if (!row) return res.status(401).json({ error: 'Account not found.' })
    res.json({
      user: publicUser(row),
      session: {
        startedAt: req.session.createdAt,
        lastSeenAt: req.session.lastSeenAt,
        idleExpiresAt: req.session.idleExpiresAt,
        absoluteExpiresAt: req.session.absoluteExpiresAt,
        policy: sessionPolicy(),
      },
    })
  } catch (e) {
    if (e.code === 'PASSWORD_CPU_UNAVAILABLE' || e.code === 'PASSWORD_CPU_RPC_ERROR') {
      return res.status(503).json({
        error: 'Authentication security service is temporarily unavailable. Please try again shortly.',
        code: 'AUTH_SERVICE_UNAVAILABLE',
      })
    }
    console.error(e)
    res.status(500).json({ error: 'An unexpected error occurred.' })
  }
})

router.post('/logout', requireAuth, async (req, res) => {
  try {
    const rawIdentifier = readSessionCookie(req)
    await revokeSession(rawIdentifier, { reason: 'Signed out by the user' })

    await writeAudit({
      userId: req.user.id,
      userName: req.user.name,
      action: 'LOGOUT',
      description: 'User logged out',
      relatedRecord: `session:${String(req.session.id).slice(0, 12)}`,
    })

    clearSessionCookie(res)
    res.json({ message: 'Logged out.' })
  } catch (e) {
    console.error(e)
    clearSessionCookie(res)
    res.status(500).json({ error: 'An unexpected error occurred.' })
  }
})

router.post('/change-password', requireAuth, async (req, res) => {
  try {
    const current_password = String(req.body?.current_password || '')
    const new_password = String(req.body?.new_password || '')

    if (!current_password || !new_password) {
      return res.status(400).json({ error: 'Current and new password are required.' })
    }
    if (new_password.length < 12) {
      return res.status(400).json({ error: 'New password must be at least 12 characters.' })
    }

    const row = await queryOne('SELECT password_hash FROM users WHERE id = ?', [req.user.id])
    const valid = await verifyPassword(current_password, row?.password_hash || DUMMY_HASH)
    if (!row || !valid) {
      await writeAudit({
        userId: req.user.id,
        userName: req.user.name,
        action: 'PASSWORD_CHANGE_FAILED',
        description: 'Change-password rejected: current password did not match',
      })
      return res.status(400).json({ error: 'Current password is incorrect.' })
    }

    const newHash = await hashPassword(new_password)
    await run('UPDATE users SET password_hash = ? WHERE id = ?', [newHash, req.user.id])

    const closedSessions = await revokeUserSessions(req.user.id, {
      reason: 'Password changed',
    })

    await writeAudit({
      userId: req.user.id,
      userName: req.user.name,
      action: 'PASSWORD_CHANGED',
      description: `User changed their own password; ${closedSessions} session(s) closed`,
      relatedRecord: `user:${req.user.id}`,
    })

    clearSessionCookie(res)
    res.json({
      message: 'Password updated. Please sign in again.',
      sessionsClosed: closedSessions,
    })
  } catch (e) {
    if (e.code === 'PASSWORD_CPU_UNAVAILABLE' || e.code === 'PASSWORD_CPU_RPC_ERROR') {
      return res.status(503).json({
        error: 'Authentication security service is temporarily unavailable. Please try again shortly.',
        code: 'AUTH_SERVICE_UNAVAILABLE',
      })
    }
    console.error(e)
    res.status(500).json({ error: 'An unexpected error occurred.' })
  }
})

/**
 * Request password recovery email.
 */
router.post('/forgot-password', async (req, res) => {
  try {
    const email = String(req.body?.email || '').trim().toLowerCase()
    if (!email) {
      return res.status(400).json({ error: 'Email address is required.' })
    }

    const user = await queryOne('SELECT * FROM users WHERE LOWER(email) = ?', [email])
    if (user && user.status === 'active') {
      const rawToken = crypto.randomBytes(32).toString('hex')
      const tokenHash = crypto.createHash('sha256').update(rawToken).digest('hex')
      const expiresAt = new Date(Date.now() + 60 * 60 * 1000) // 1 hour

      // Store one-way SHA-256 hash in DB to prevent exposure in auto_explain or query logs
      try {
        await run(
          'UPDATE users SET reset_token = ?, reset_token_expires_at = ? WHERE id = ?',
          [tokenHash, expiresAt, user.id]
        )

        // Construct reset URL with raw token for email
        const host = req.get('host') || 'adelefinancing.com'
        const protocol = req.protocol === 'https' || req.get('x-forwarded-proto') === 'https' ? 'https' : 'http'
        const resetUrl = `${protocol}://${host}/admin/login?reset_token=${rawToken}`

        await sendPasswordResetEmail({
          toEmail: user.email,
          userName: user.full_name,
          resetUrl,
          token: rawToken,
        })
      } catch (tokenErr) {
        console.warn('Password recovery email not sent (reset_token column unavailable):', tokenErr.message)
      }
    }

    // Always respond with identical message to prevent user enumeration
    res.json({
      message: 'If an active account exists for that email, recovery instructions have been sent.',
    })
  } catch (e) {
    if (e.code === 'PASSWORD_CPU_UNAVAILABLE' || e.code === 'PASSWORD_CPU_RPC_ERROR') {
      return res.status(503).json({
        error: 'Authentication security service is temporarily unavailable. Please try again shortly.',
        code: 'AUTH_SERVICE_UNAVAILABLE',
      })
    }
    console.error(e)
    res.status(500).json({ error: 'An unexpected error occurred.' })
  }
})

/**
 * Perform password reset using token.
 */
router.post('/reset-password', async (req, res) => {
  try {
    const token = String(req.body?.token || '').trim()
    const new_password = String(req.body?.new_password || '')

    if (!token || !new_password) {
      return res.status(400).json({ error: 'Reset token and new password are required.' })
    }
    if (new_password.length < 12) {
      return res.status(400).json({ error: 'New password must be at least 12 characters.' })
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
    // Look up by SHA-256 hash first; fallback to raw token to support any in-flight unhashed tokens
    let user
    try {
      user = await queryOne(
        'SELECT * FROM users WHERE (reset_token = ? OR reset_token = ?) AND reset_token_expires_at > CURRENT_TIMESTAMP',
        [tokenHash, token]
      )
    } catch (tokenErr) {
      console.warn('Reset token check failed:', tokenErr.message)
      return res.status(400).json({ error: 'Invalid or expired password reset token.' })
    }

    if (!user) {
      return res.status(400).json({ error: 'Invalid or expired password reset token.' })
    }

    const newHash = await hashPassword(new_password)
    await run(
      'UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires_at = NULL WHERE id = ?',
      [newHash, user.id]
    )

    const closed = await revokeUserSessions(user.id, {
      reason: 'Password reset via email token',
    })

    await writeAudit({
      userId: user.id,
      userName: user.full_name,
      action: 'PASSWORD_RESET_COMPLETED',
      description: `User reset password via email recovery token; ${closed} session(s) closed`,
      relatedRecord: `user:${user.id}`,
    })

    res.json({ message: 'Password has been reset successfully. You can now log in.' })
  } catch (e) {
    if (e.code === 'PASSWORD_CPU_UNAVAILABLE' || e.code === 'PASSWORD_CPU_RPC_ERROR') {
      return res.status(503).json({
        error: 'Authentication security service is temporarily unavailable. Please try again shortly.',
        code: 'AUTH_SERVICE_UNAVAILABLE',
      })
    }
    console.error(e)
    res.status(500).json({ error: 'An unexpected error occurred.' })
  }
})

export default router
