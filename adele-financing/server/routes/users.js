import { Router } from 'express'
import { queryAll, queryOne, run, withTransaction } from '../db.js'
import { requireAuth, requireRole, handleError } from '../auth.js'
import { revokeUserSessions } from '../session.js'
import { writeAudit, isValidRwPhone, rwPhoneFull } from '../utils.js'
import { hashPassword } from '../crypto.js'

const router = Router()

/**
 * Valid staff roles.
 * super_admin can only be assigned by existing Super Admins.
 */
const ROLES = ['super_admin', 'loan_officer', 'finance_officer', 'manager']

/**
 * Safe projection: NEVER exposes password_hash, reset_token, or reset_token_expires_at.
 */
const SAFE_USER_COLUMNS = 'id, full_name, email, phone, role, status, created_at'

function mapUser(row) {
  if (!row) return null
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

/**
 * Safe error handling: never exposes raw PostgreSQL error codes, internal constraints,
 * table names, database schema or credentials to the client.
 */
function handleUserError(res, e, action = 'Operation') {
  console.error(`[USERS_ERROR] ${action} failed:`, {
    code: e.code || 'UNKNOWN',
    message: e.message ? String(e.message).slice(0, 100) : 'Unknown error',
  })

  if (e?.statusCode) {
    return res.status(e.statusCode).json({ error: e.message })
  }

  // PostgreSQL Unique Violation on email
  if (e?.code === '23505' || String(e?.message).includes('unique')) {
    return res.status(409).json({
      error: 'A staff member with this email address already exists.',
    })
  }

  // PostgreSQL Check Constraint or Foreign Key Violation
  if (e?.code === '23514' || e?.code === '23503') {
    return res.status(400).json({
      error: 'Invalid staff attributes provided. Please verify the assigned role and details.',
    })
  }

  // PostgreSQL NOT NULL violation
  if (e?.code === '23502') {
    return res.status(400).json({
      error: 'Missing required staff information.',
    })
  }

  handleError(res, e)
}

// ---------------------------------------------------------------------------
// GET /api/users  — List all staff accounts (super_admin only)
// ---------------------------------------------------------------------------
router.get('/', requireAuth, requireRole('super_admin'), async (req, res) => {
  try {
    const rows = await queryAll(
      `SELECT ${SAFE_USER_COLUMNS} FROM users ORDER BY id ASC`,
      [],
    )
    res.json({ users: rows.map(mapUser) })
  } catch (e) {
    handleUserError(res, e, 'GET /api/users')
  }
})

// ---------------------------------------------------------------------------
// GET /api/users/roles  — Role catalog (authenticated staff)
// ---------------------------------------------------------------------------
router.get('/roles', requireAuth, async (req, res) => {
  try {
    let roles
    try {
      const rows = await queryAll('SELECT id, name, description FROM roles ORDER BY id ASC', [])
      roles = rows.length > 0 ? rows : ROLES.map((name, i) => ({ id: i + 1, name, description: null }))
    } catch {
      roles = ROLES.map((name, i) => ({ id: i + 1, name, description: null }))
    }
    res.json({ roles })
  } catch (e) {
    handleUserError(res, e, 'GET /api/users/roles')
  }
})

// ---------------------------------------------------------------------------
// POST /api/users  — Create new staff account (super_admin only)
// ---------------------------------------------------------------------------
router.post('/', requireAuth, requireRole('super_admin'), async (req, res) => {
  try {
    const { full_name, email, phone, role, status = 'active', password } = req.body || {}

    if (!full_name || !email || !role || !password) {
      return res.status(400).json({ error: 'Full name, email, role and password are required.' })
    }

    const trimmedName = String(full_name).trim()
    const trimmedEmail = String(email).trim().toLowerCase()
    const trimmedRole = String(role).trim()
    const trimmedStatus = status === 'inactive' ? 'inactive' : 'active'

    if (!ROLES.includes(trimmedRole)) {
      return res.status(400).json({ error: `Invalid role. Valid roles are: ${ROLES.join(', ')}.` })
    }

    // Privilege escalation protection
    if (trimmedRole === 'super_admin' && req.user.role !== 'super_admin') {
      return res.status(403).json({ error: 'Only an active Super Admin may assign the super_admin role.' })
    }

    if (String(password).length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters.' })
    }

    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedEmail)) {
      return res.status(400).json({ error: 'Please provide a valid email address.' })
    }

    if (phone && phone.trim() !== '' && !isValidRwPhone(phone)) {
      return res.status(400).json({ error: 'Phone number must be a valid 9-digit Rwandan number (e.g. 78XXXXXXX).' })
    }
    const normalizedPhone = phone && phone.trim() !== '' ? rwPhoneFull(phone) : null

    // Check duplicate email
    const existing = await queryOne('SELECT id FROM users WHERE email = ?', [trimmedEmail])
    if (existing) {
      return res.status(409).json({ error: 'A staff member with this email address already exists.' })
    }

    // Password hashing via PBKDF2 (Native WebCrypto in Workers)
    const password_hash = await hashPassword(String(password))

    // Database Insertion
    const info = await run(
      `INSERT INTO users (full_name, email, phone, password_hash, role, status)
       VALUES (?, ?, ?, ?, ?, ?)`,
      [trimmedName, trimmedEmail, normalizedPhone, password_hash, trimmedRole, trimmedStatus],
    )

    // Audit Logging
    await writeAudit({
      userId: req.user.id,
      userName: req.user.name,
      action: 'USER_CREATED',
      description: `Created staff account with role ${trimmedRole}`,
      relatedRecord: `user:${trimmedEmail}`,
    }).catch((auditErr) => {
      console.warn('[USERS_AUDIT_WARN] Non-fatal audit log failure on staff creation:', auditErr.message)
    })

    // Fetch newly created user record
    const row = await queryOne(`SELECT ${SAFE_USER_COLUMNS} FROM users WHERE id = ?`, [info.lastInsertRowid])
    res.status(201).json({ user: mapUser(row) })
  } catch (e) {
    handleUserError(res, e, 'POST /api/users')
  }
})

// ---------------------------------------------------------------------------
// PUT /api/users/:id  — Edit staff account (super_admin only)
// Transaction-safe against concurrent deactivation/demotion of last Super Admin.
// ---------------------------------------------------------------------------
router.put('/:id', requireAuth, requireRole('super_admin'), async (req, res) => {
  try {
    const targetId = Number(req.params.id)
    if (!Number.isInteger(targetId) || targetId < 1) {
      return res.status(400).json({ error: 'Invalid user id.' })
    }

    const { full_name, email, phone, role, status, password } = req.body || {}

    // Run the update within a serialised transaction with row locking
    const updateResult = await withTransaction(async (tx) => {
      // 1. Lock the target user row
      const targetUser = await tx.queryOne(
        `SELECT id, full_name, email, phone, role, status FROM users WHERE id = ? FOR UPDATE`,
        [targetId],
      )
      if (!targetUser) {
        const notFoundErr = new Error('User not found.')
        notFoundErr.statusCode = 404
        throw notFoundErr
      }

      const updated = {
        full_name: full_name !== undefined ? String(full_name).trim() : targetUser.full_name,
        email: email !== undefined ? String(email).trim().toLowerCase() : targetUser.email,
        role: role !== undefined ? String(role).trim() : targetUser.role,
        status: status !== undefined ? (status === 'inactive' ? 'inactive' : 'active') : targetUser.status,
        phone: phone !== undefined ? phone : targetUser.phone,
      }

      if (!ROLES.includes(updated.role)) {
        const roleErr = new Error(`Invalid role. Valid roles are: ${ROLES.join(', ')}.`)
        roleErr.statusCode = 400
        throw roleErr
      }

      // Privilege escalation protection
      if (updated.role === 'super_admin' && req.user.role !== 'super_admin') {
        const escErr = new Error('Only an active Super Admin may assign the super_admin role.')
        escErr.statusCode = 403
        throw escErr
      }

      // Transaction-safe check on last active Super Admin:
      if (targetUser.role === 'super_admin' && targetUser.status === 'active') {
        const isDemoting = updated.role !== 'super_admin'
        const isDeactivating = updated.status !== 'active'

        if (isDemoting || isDeactivating) {
          const activeAdmins = await tx.queryAll(
            `SELECT id FROM users WHERE role = 'super_admin' AND status = 'active' FOR UPDATE`,
            [],
          )
          if (activeAdmins.length <= 1) {
            const lastAdminErr = new Error(
              'Cannot demote or deactivate the last active Super Admin. Create and activate another Super Admin first.',
            )
            lastAdminErr.statusCode = 400
            throw lastAdminErr
          }
        }
      }

      // Email uniqueness
      if (updated.email && updated.email !== targetUser.email) {
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(updated.email)) {
          const emailFmtErr = new Error('Please provide a valid email address.')
          emailFmtErr.statusCode = 400
          throw emailFmtErr
        }
        const dup = await tx.queryOne(
          `SELECT id FROM users WHERE email = ? AND id != ?`,
          [updated.email, targetId],
        )
        if (dup) {
          const dupErr = new Error('A staff member with this email address already exists.')
          dupErr.statusCode = 409
          throw dupErr
        }
      }

      // Phone formatting
      if (updated.phone && String(updated.phone).trim() !== '' && !isValidRwPhone(updated.phone)) {
        const phoneErr = new Error('Phone number must be a valid 9-digit Rwandan number (e.g. 78XXXXXXX).')
        phoneErr.statusCode = 400
        throw phoneErr
      }
      const normalizedPhone =
        updated.phone && String(updated.phone).trim() !== '' ? rwPhoneFull(updated.phone) : null

      // Apply base updates
      await tx.run(
        `UPDATE users SET full_name = ?, email = ?, phone = ?, role = ?, status = ? WHERE id = ?`,
        [updated.full_name, updated.email, normalizedPhone, updated.role, updated.status, targetId],
      )

      let passwordChanged = false
      if (password) {
        if (String(password).length < 12) {
          const pwdErr = new Error('New password must be at least 12 characters.')
          pwdErr.statusCode = 400
          throw pwdErr
        }
        const password_hash = await hashPassword(String(password))
        await tx.run(
          `UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires_at = NULL WHERE id = ?`,
          [password_hash, targetId],
        )
        passwordChanged = true
      }

      const roleOrStatusChanged =
        targetUser.status !== updated.status || targetUser.role !== updated.role

      return {
        previousEmail: targetUser.email,
        updated,
        passwordChanged,
        roleOrStatusChanged,
      }
    })

    // Post-transaction actions
    if (updateResult.passwordChanged) {
      const closed = await revokeUserSessions(targetId, {
        reason: 'Password reset by Super Admin',
        revokedBy: req.user.id,
      })
      await writeAudit({
        userId: req.user.id,
        userName: req.user.name,
        action: 'PASSWORD_RESET',
        description: `Reset password for staff member; ${closed} session(s) revoked`,
        relatedRecord: `user:${targetId}`,
      }).catch(() => {})
    }

    if (updateResult.roleOrStatusChanged) {
      await revokeUserSessions(targetId, {
        reason:
          updateResult.updated.status !== 'active'
            ? 'Account deactivated by Super Admin'
            : 'Role changed by Super Admin',
        revokedBy: req.user.id,
      })
    }

    await writeAudit({
      userId: req.user.id,
      userName: req.user.name,
      action: 'USER_UPDATED',
      description: `Updated staff role/status: role=${updateResult.updated.role}, status=${updateResult.updated.status}`,
      relatedRecord: `user:${updateResult.previousEmail}`,
    }).catch(() => {})

    const row = await queryOne(`SELECT ${SAFE_USER_COLUMNS} FROM users WHERE id = ?`, [targetId])
    res.json({ user: mapUser(row) })
  } catch (e) {
    handleUserError(res, e, 'PUT /api/users/:id')
  }
})

// ---------------------------------------------------------------------------
// DELETE /api/users/:id  — Strictly Safe Deactivation (NO Physical Deletion)
// ---------------------------------------------------------------------------
router.delete('/:id', requireAuth, requireRole('super_admin'), async (req, res) => {
  try {
    const targetId = Number(req.params.id)
    if (!Number.isInteger(targetId) || targetId < 1) {
      return res.status(400).json({ error: 'Invalid user id.' })
    }

    // Guard: Cannot remove / deactivate own account
    if (targetId === req.user.id) {
      return res.status(400).json({ error: 'You cannot remove or deactivate your own account.' })
    }

    // Execute deactivation with transaction-safe last-admin protection
    const deactivationResult = await withTransaction(async (tx) => {
      const targetUser = await tx.queryOne(
        `SELECT id, full_name, email, role, status FROM users WHERE id = ? FOR UPDATE`,
        [targetId],
      )
      if (!targetUser) {
        const notFoundErr = new Error('User not found.')
        notFoundErr.statusCode = 404
        throw notFoundErr
      }

      // If active super_admin, verify not the last active super admin
      if (targetUser.role === 'super_admin' && targetUser.status === 'active') {
        const activeAdmins = await tx.queryAll(
          `SELECT id FROM users WHERE role = 'super_admin' AND status = 'active' FOR UPDATE`,
          [],
        )
        if (activeAdmins.length <= 1) {
          const lastAdminErr = new Error(
            'Cannot deactivate the last active Super Admin. Create and activate another Super Admin first.',
          )
          lastAdminErr.statusCode = 400
          throw lastAdminErr
        }
      }

      // Safe deactivation: strictly UPDATE status = 'inactive' (NO physical DELETE)
      await tx.run(
        `UPDATE users SET status = 'inactive' WHERE id = ?`,
        [targetId],
      )

      return targetUser
    })

    // Revoke all active sessions for this account immediately
    await revokeUserSessions(targetId, {
      reason: 'Account deactivated (safe removal) by Super Admin',
      revokedBy: req.user.id,
    })

    await writeAudit({
      userId: req.user.id,
      userName: req.user.name,
      action: 'USER_DEACTIVATED',
      description: `Safely deactivated staff account — historical records preserved`,
      relatedRecord: `user:${deactivationResult.email}`,
    }).catch(() => {})

    res.json({
      message: `${deactivationResult.full_name}'s account has been deactivated. Historical records and audit trails remain preserved.`,
      action: 'deactivated',
    })
  } catch (e) {
    handleUserError(res, e, 'DELETE /api/users/:id')
  }
})

export default router
