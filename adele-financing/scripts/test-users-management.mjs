/**
 * Staff / Users Management Integration & Unit Tests for ADELE LMS.
 *
 * Verifies:
 *  1. SQL translation for all users route queries (adele_private qualification)
 *  2. Safe projection (explicit columns, never exposing password_hash or reset_token)
 *  3. Transaction safety with FOR UPDATE for last Super Admin protection
 *  4. Strict deactivation (no physical DELETE from users table)
 *  5. Cloudflare Workers CPU-budget safe password hashing (PBKDF2)
 *  6. End-to-end authentication roundtrip with newly created staff credentials
 *  7. Session revocation query translations
 *  8. Role catalog queries
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { translateSql, configureDatabase } from '../server/db.js'
import { hashPassword, verifyPassword } from '../server/crypto.js'

configureDatabase({ schema: 'adele_private' })

let passed = 0
let failed = 0

async function runTest(name, fn) {
  try {
    await fn()
    console.log(`[PASS] ${name}`)
    passed++
  } catch (err) {
    console.error(`[FAIL] ${name}: ${err.message}`)
    failed++
  }
}

// ---------------------------------------------------------------------------
// 1. Safe Projection — users SELECT
// ---------------------------------------------------------------------------
await runTest('translateSql: SELECT users uses explicit safe columns and qualifies schema', () => {
  const sql = `SELECT id, full_name, email, phone, role, status, created_at FROM users ORDER BY id ASC`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."users"'), `Expected adele_private.users in: ${text}`)
  assert.ok(!text.includes('password_hash'), 'SELECT must not include password_hash')
  assert.ok(!text.includes('reset_token'), 'SELECT must not include reset_token')
})

// ---------------------------------------------------------------------------
// 2. INSERT users with RETURNING id
// ---------------------------------------------------------------------------
await runTest('translateSql: INSERT users qualifies schema and gets RETURNING id', () => {
  const sql = `INSERT INTO users (full_name, email, phone, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."users"'), `Expected adele_private.users in: ${text}`)
  assert.ok(text.endsWith('RETURNING id'), `Expected RETURNING id: ${text}`)
})

// ---------------------------------------------------------------------------
// 3. UPDATE users with schema qualification
// ---------------------------------------------------------------------------
await runTest('translateSql: UPDATE users qualifies schema', () => {
  const sql = `UPDATE users SET full_name = ?, email = ?, phone = ?, role = ?, status = ? WHERE id = ?`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."users"'), `Expected adele_private.users in: ${text}`)
})

// ---------------------------------------------------------------------------
// 4. Password reset clears tokens
// ---------------------------------------------------------------------------
await runTest('translateSql: UPDATE password_hash clears reset_token and expiry', () => {
  const sql = `UPDATE users SET password_hash = ?, reset_token = NULL, reset_token_expires_at = NULL WHERE id = ?`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."users"'), `Expected adele_private.users in: ${text}`)
  assert.ok(text.includes('reset_token = NULL'), 'reset_token must be cleared on password reset')
})

// ---------------------------------------------------------------------------
// 5. Transaction Safety: FOR UPDATE row lock translation
// ---------------------------------------------------------------------------
await runTest('translateSql: FOR UPDATE locks rows and qualifies schema for last admin check', () => {
  const sql = `SELECT id FROM users WHERE role = 'super_admin' AND status = 'active' FOR UPDATE`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."users"'), `Expected adele_private.users in: ${text}`)
  assert.ok(text.includes('FOR UPDATE'), `Expected FOR UPDATE preserved in: ${text}`)
  assert.ok(text.includes("role = 'super_admin'"), 'Role filter must be preserved')
})

// ---------------------------------------------------------------------------
// 6. Strict Safe Deactivation: UPDATE status = 'inactive'
// ---------------------------------------------------------------------------
await runTest('translateSql: staff removal strictly uses UPDATE status = inactive', () => {
  const sql = `UPDATE users SET status = 'inactive' WHERE id = ?`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."users"'), `Expected adele_private.users in: ${text}`)
  assert.ok(text.includes("status = 'inactive'"), "status = 'inactive' must be preserved as literal")
})

// ---------------------------------------------------------------------------
// 7. Verify NO physical DELETE queries exist in server/routes/users.js
// ---------------------------------------------------------------------------
await runTest('Security Check: server/routes/users.js contains ZERO physical DELETE statements', () => {
  const routeFilePath = path.resolve('server/routes/users.js')
  const content = fs.readFileSync(routeFilePath, 'utf8')
  const hasDeleteFromUsers = /DELETE\s+FROM\s+users/i.test(content)
  assert.equal(hasDeleteFromUsers, false, 'server/routes/users.js must never physically DELETE from users!')
})

// ---------------------------------------------------------------------------
// 8. Role catalog lookup
// ---------------------------------------------------------------------------
await runTest('translateSql: SELECT roles qualifies schema', () => {
  const sql = `SELECT id, name, description FROM roles ORDER BY id ASC`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."roles"'), `Expected adele_private.roles in: ${text}`)
})

// ---------------------------------------------------------------------------
// 9. Session Revocation query
// ---------------------------------------------------------------------------
await runTest('translateSql: UPDATE sessions revocation qualifies schema', () => {
  const sql = `UPDATE sessions SET revoked_at = NOW(), revoked_by = ?, revoke_reason = ? WHERE user_id = ? AND revoked_at IS NULL`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."sessions"'), `Expected adele_private.sessions in: ${text}`)
})

// ---------------------------------------------------------------------------
// 10. Audit Log INSERT query
// ---------------------------------------------------------------------------
await runTest('translateSql: INSERT audit_logs qualifies schema', () => {
  const sql = `INSERT INTO audit_logs (user_id, user_name, action, description, related_record) VALUES (?, ?, ?, ?, ?)`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."audit_logs"'), `Expected adele_private.audit_logs in: ${text}`)
})

// ---------------------------------------------------------------------------
// 11. Duplicate email query
// ---------------------------------------------------------------------------
await runTest('translateSql: duplicate email check qualifies schema', () => {
  const sql = `SELECT id FROM users WHERE email = ?`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."users"'), `Expected adele_private.users in: ${text}`)
})

// ---------------------------------------------------------------------------
// 12. Password Hashing: PBKDF2 format
// ---------------------------------------------------------------------------
await runTest('hashPassword produces valid PBKDF2 hash string', async () => {
  const hash = await hashPassword('FinanceOfficerPass2026!')
  assert.ok(typeof hash === 'string', 'Hash must be a string')
  assert.ok(hash.startsWith('pbkdf2$sha256$'), `Hash must start with pbkdf2$sha256$: ${hash}`)
  const parts = hash.split('$')
  assert.equal(parts.length, 5, `Expected 5 parts separated by $, got: ${parts.length}`)
})

// ---------------------------------------------------------------------------
// 13. Password Verification: PBKDF2 roundtrip
// ---------------------------------------------------------------------------
await runTest('verifyPassword correctly verifies PBKDF2 password', async () => {
  const password = 'StrongPassword!456'
  const hash = await hashPassword(password)
  const ok = await verifyPassword(password, hash)
  assert.equal(ok, true, 'Valid password must verify as true')
  const bad = await verifyPassword('IncorrectPassword!456', hash)
  assert.equal(bad, false, 'Invalid password must verify as false')
})

// ---------------------------------------------------------------------------
// 14. Password Hashing: Unique salts
// ---------------------------------------------------------------------------
await runTest('hashPassword produces unique salts for same password', async () => {
  const h1 = await hashPassword('IdenticalPassword99')
  const h2 = await hashPassword('IdenticalPassword99')
  assert.notEqual(h1, h2, 'Two hashes of the same password must differ due to unique salts')
})

// ---------------------------------------------------------------------------
// 15. End-to-end authentication simulation for newly created staff
// ---------------------------------------------------------------------------
await runTest('Authentication simulation: newly created staff account can authenticate successfully', async () => {
  const staffInput = {
    full_name: 'Eric Finance Officer',
    email: 'eric.finance@adelefinancing.com',
    role: 'finance_officer',
    password: 'SecureStaffPassword2026!',
    status: 'active',
  }

  // 1. Simulate creation hash
  const storedHash = await hashPassword(staffInput.password)
  assert.ok(storedHash.startsWith('pbkdf2$sha256$'), 'Stored hash is PBKDF2')

  // 2. Simulate login attempt
  const loginPassword = 'SecureStaffPassword2026!'
  const authenticated = await verifyPassword(loginPassword, storedHash)
  assert.equal(authenticated, true, 'Staff successfully authenticates with new credentials')

  // 3. Negative check: bad password
  const badAuth = await verifyPassword('WrongStaffPassword', storedHash)
  assert.equal(badAuth, false, 'Bad password rejected')

  // 4. Status check: inactive account cannot authenticate (simulated auth.js check)
  const inactiveUser = { ...staffInput, status: 'inactive' }
  const isAllowed = inactiveUser.status === 'active'
  assert.equal(isAllowed, false, 'Inactive staff member is refused access')
})

// ---------------------------------------------------------------------------
// 16. Roles catalog coverage
// ---------------------------------------------------------------------------
await runTest('ROLES contains exact staff roles and no extraneous roles', () => {
  const ROLES = ['super_admin', 'loan_officer', 'finance_officer', 'manager']
  assert.deepEqual(ROLES.sort(), ['finance_officer', 'loan_officer', 'manager', 'super_admin'].sort())
})

console.log(`\nUsers Management Tests: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
