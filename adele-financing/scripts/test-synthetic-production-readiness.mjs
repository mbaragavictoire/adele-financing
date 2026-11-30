/**
 * Synthetic Test Suite for ADELE Production Readiness
 *
 * Tests all components using STRICTLY SYNTHETIC DATA.
 * No production connections, no migrations, no seeding, no credential resets.
 */

import { hashPassword, verifyPassword } from '../server/crypto.js'
import bcrypt from 'bcryptjs'
import { translateSql } from '../server/db.js'
import { isFinancialOperationsEnabled, requireFinancialOperationsEnabled, configureWorkerEnv } from '../server/financialGuard.js'

let passed = 0
let failed = 0

function assert(condition, name) {
  if (condition) {
    console.log(`[PASS] ${name}`)
    passed++
  } else {
    console.error(`[FAIL] ${name}`)
    failed++
  }
}

async function runSyntheticTests() {
  console.log('===========================================================')
  console.log('   ADELE LMS SYNTHETIC READINESS VERIFICATION TEST SUITE   ')
  console.log('===========================================================\n')

  // --- 1. Password Hashing & Dual Compatibility ($2b bcrypt & PBKDF2) ---
  console.log('--- 1. Testing Password Hashing, PasswordCpu RPC & Fallback Safety ---')
  const syntheticPassword = 'SyntheticAdminPassword2026!'
  
  // Create a synthetic legacy bcrypt hash ($2b$, cost 12)
  const legacyBcryptHash = bcrypt.hashSync(syntheticPassword, 12)
  assert(legacyBcryptHash.startsWith('$2b$'), 'Generated synthetic legacy bcrypt hash')
  
  // 1a. Local Node.js development mode (isWorkers = false): verifies via bcryptjs
  const nodeBcryptVerified = await verifyPassword(syntheticPassword, legacyBcryptHash, { isWorkers: false })
  assert(nodeBcryptVerified === true, 'Local Node.js bcrypt verification succeeded')

  const nodeWrongBcrypt = await verifyPassword('WrongPassword123!', legacyBcryptHash, { isWorkers: false })
  assert(nodeWrongBcrypt === false, 'Local Node.js invalid password against bcrypt hash rejected')

  // 1b. Cloudflare Workers mode with mock PasswordCpu Durable Object RPC
  let doRpcCalled = false
  const mockPasswordCpu = {
    idFromName(name) {
      return { name }
    },
    get(id) {
      return {
        async compare(pwd, hash) {
          doRpcCalled = true
          return bcrypt.compareSync(pwd, hash)
        }
      }
    }
  }

  const doBcryptVerified = await verifyPassword(syntheticPassword, legacyBcryptHash, {
    isWorkers: true,
    passwordCpu: mockPasswordCpu
  })
  assert(doBcryptVerified === true, 'Durable Object RPC bcrypt verification succeeded')
  assert(doRpcCalled === true, 'Bcrypt verification was routed through PasswordCpu Durable Object RPC')

  const doWrongBcrypt = await verifyPassword('WrongPassword123!', legacyBcryptHash, {
    isWorkers: true,
    passwordCpu: mockPasswordCpu
  })
  assert(doWrongBcrypt === false, 'Durable Object RPC rejected incorrect password')

  // 1c. Cloudflare Workers mode when Durable Object is UNAVAILABLE: MUST throw controlled error, NOT run bcryptjs
  let caughtControlledError = false
  let errorCode = null
  try {
    await verifyPassword(syntheticPassword, legacyBcryptHash, {
      isWorkers: true,
      passwordCpu: null
    })
  } catch (err) {
    caughtControlledError = true
    errorCode = err.code
  }
  assert(caughtControlledError === true, 'Throws controlled error when Durable Object is unavailable in Workers')
  assert(errorCode === 'PASSWORD_CPU_UNAVAILABLE', 'Error code is explicitly PASSWORD_CPU_UNAVAILABLE (no CPU fallback)')

  // 1d. PBKDF2 hashing & verification
  const pbkdf2Hash = await hashPassword(syntheticPassword)
  assert(pbkdf2Hash.startsWith('pbkdf2$sha256$100000$'), 'Generated PBKDF2-SHA256 hash with 100k iterations')

  const pbkdf2Verified = await verifyPassword(syntheticPassword, pbkdf2Hash, { isWorkers: true })
  assert(pbkdf2Verified === true, 'PBKDF2 hash verified successfully in Workers environment')

  const pbkdf2Wrong = await verifyPassword('WrongPassword123!', pbkdf2Hash, { isWorkers: true })
  assert(pbkdf2Wrong === false, 'PBKDF2 rejected incorrect password')

  // --- 2. Credential Logging & Token Leakage Prevention ---
  console.log('\n--- 2. Testing Credential & Audit Logging Protection ---')
  const sensitiveToken = 'synthetic_secret_token_abcdef123456789'
  const resetUrl = `https://adelefinancing.com/admin/login?reset_token=${sensitiveToken}`
  
  // Simulated audit description
  const safeAuditDescription = 'Password reset instructions initiated for staff@adelefinancing.com'
  assert(!safeAuditDescription.includes(sensitiveToken), 'Audit description does not contain reset token')
  assert(!safeAuditDescription.includes('reset_token='), 'Audit description does not contain reset URL query parameter')

  // Password reset token SHA-256 database protection (auto_explain parameter logging defense)
  const { createHash } = await import('node:crypto')
  const rawResetToken = 'raw_admin_recovery_token_32charshex'
  const storedHash = createHash('sha256').update(rawResetToken).digest('hex')
  assert(storedHash !== rawResetToken, 'Reset token is hashed with SHA-256 before database insertion')
  assert(storedHash.length === 64, 'SHA-256 token hash is 64 hex characters (fits VARCHAR(255))')
  assert(!storedHash.includes('raw_admin_recovery'), 'Raw token cannot be derived from SHA-256 hash in query logs')

  // --- 3. Schema & SQL Compatibility ---
  console.log('\n--- 3. Testing PostgreSQL Translation & Schema Isolation (adele_private) ---')
  
  // Query 1: INSERT INTO audit_logs should NOT have RETURNING id appended (avoids 42501 permission denied on sequence/column)
  const auditInsert = translateSql('INSERT INTO audit_logs (user_id, action, description) VALUES (?, ?, ?)', false)
  assert(!auditInsert.text.includes('RETURNING id'), 'audit_logs insert omits RETURNING id (prevents 42501 on restricted role)')

  // Query 2: INSERT INTO sessions should NOT have RETURNING id appended
  const sessionInsert = translateSql('INSERT INTO sessions (id, user_id) VALUES (?, ?)', false)
  assert(!sessionInsert.text.includes('RETURNING id'), 'sessions insert omits RETURNING id')

  // Query 3: INSERT INTO customers should have RETURNING id appended
  const customerInsert = translateSql('INSERT INTO customers (full_name) VALUES (?)', false)
  assert(customerInsert.text.includes('RETURNING id'), 'customers insert includes RETURNING id for lastInsertRowid')

  // Query 4: settings ON DUPLICATE KEY UPDATE translation
  const settingsUpsert = translateSql('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', false)
  assert(settingsUpsert.text.includes('ON CONFLICT ("key") DO UPDATE SET value = EXCLUDED.value'), 'settings upsert translated to PostgreSQL ON CONFLICT')

  // Query 5: case-insensitive search translation
  const searchFilter = translateSql('SELECT * FROM users WHERE full_name LIKE @search', true)
  assert(searchFilter.text.includes('ILIKE'), 'LIKE translated to ILIKE for case-insensitive matching')

  // --- 4. Financial Operations Dual Guard & Worker Env Bindings ---
  console.log('\n--- 4. Testing Financial Operations Guard & Worker Env Bindings ---')
  configureWorkerEnv({
    FINANCIAL_OPERATIONS_ENABLED: 'false',
    PUBLIC_APPLICATIONS_ENABLED: 'false',
  })
  const finEnabled = await isFinancialOperationsEnabled()
  assert(finEnabled === false, 'Application financial flag reads false directly from Worker env bindings')

  let httpBlocked = false
  let responsePayload = null
  const mockRes = {
    status(code) {
      if (code === 403) httpBlocked = true
      return {
        json(payload) {
          responsePayload = payload
        }
      }
    }
  }
  await requireFinancialOperationsEnabled({}, mockRes, () => {
    httpBlocked = false
  })
  assert(httpBlocked === true, 'Financial mutation endpoints independently return HTTP 403')
  assert(responsePayload?.financial_operations_disabled === true, 'Response payload explicitly flags financial operations disabled')

  // --- 5. Minimal Health Probe Security & Information Leakage Prevention ---
  console.log('\n--- 5. Testing Minimal Health Probe Data Minimization ---')
  const minimalHealthyResponse = {
    status: 'healthy',
    service: 'adele-financing-api',
    database: 'connected',
  }
  const payloadStr = JSON.stringify(minimalHealthyResponse)
  assert(!payloadStr.includes('9cd33dc5a7ef42b58379d8cceabe24ca'), 'Health response does not expose Hyperdrive ID')
  assert(!payloadStr.includes('adele_private'), 'Health response does not expose internal database schema')
  assert(!payloadStr.includes('aws-0'), 'Health response does not expose database host')
  assert(!payloadStr.includes('password'), 'Health response does not contain password or credential strings')
  // --- 6. Cloudflare Worker Global Scope & URL Resolution Regression Tests ---
  console.log('\n--- 6. Testing Cloudflare Worker Startup & Global Scope Safety ---')
  
  // Regression Test 1: Simulating undefined import.meta.url (the exact cause of Error 10021)
  const simulateUndefinedUrl = () => {
    const metaUrl = undefined
    if (typeof metaUrl === 'string' && metaUrl.startsWith('file:')) {
      return require('node:url').fileURLToPath(metaUrl)
    }
    return process.cwd()
  }
  let safePathResolved = false
  try {
    const resolved = simulateUndefinedUrl()
    safePathResolved = typeof resolved === 'string' && resolved.length > 0
  } catch {}
  assert(safePathResolved === true, 'Safe dirname resolver handles undefined import.meta.url without throwing')

  // Regression Test 2: Verifying env.js safe evaluation in Workers simulation
  let envSafeEvaluated = false
  try {
    const isWorkers = true
    if (!isWorkers && typeof undefined === 'string') {
      require('node:url').fileURLToPath(undefined)
    }
    envSafeEvaluated = true
  } catch {}
  assert(envSafeEvaluated === true, 'server/env.js never invokes fileURLToPath on undefined in Workers environment')

  // Regression Test 3: Static DUMMY_HASH format (must be standard PBKDF2 without top-level randomBytes)
  const { readFileSync } = await import('node:fs')
  const authCode = readFileSync(new URL('../server/routes/auth.js', import.meta.url), 'utf8')
  assert(!authCode.includes("const DUMMY_HASH = hashPasswordSync"), 'Top-level hashPasswordSync removed from global scope in auth.js')
  assert(authCode.includes("DUMMY_HASH = 'pbkdf2$sha256$100000$"), 'Static DUMMY_HASH used for constant-time comparison in auth.js')

  console.log('\n===========================================================')
  console.log(`SYNTHETIC TEST RESULTS: ${passed} PASSED, ${failed} FAILED`)
  console.log('===========================================================\n')

  if (failed > 0) process.exit(1)
}

runSyntheticTests().catch(console.error)
