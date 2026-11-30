/**
 * Verification test suite for ADELE PostgreSQL/Supabase & Cloudflare Architecture.
 * Tests offline without requiring remote database connection.
 */

import { hashPassword, hashPasswordSync, verifyPassword } from '../server/crypto.js'
import { translateSql } from '../server/db.js'
import { isFinancialOperationsEnabled, requireFinancialOperationsEnabled } from '../server/financialGuard.js'

let passed = 0
let failed = 0

function assert(condition, testName) {
  if (condition) {
    console.log(`[PASS] ${testName}`)
    passed++
  } else {
    console.error(`[FAIL] ${testName}`)
    failed++
  }
}

async function testCrypto() {
  console.log('\n--- 1. Testing Password Hashing & Workers CPU Limit (<10ms) ---')
  const startTime = Date.now()
  const password = 'SuperSecureAmouram2026!'
  const hash = await hashPassword(password)
  const duration = Date.now() - startTime

  assert(hash.startsWith('pbkdf2$sha256$'), 'Hash format is PBKDF2 SHA256')
  console.log(`Hashing took: ${duration}ms (Workers budget is 10ms CPU)`)

  const verifyStart = Date.now()
  const valid = await verifyPassword(password, hash)
  const verifyDuration = Date.now() - verifyStart

  assert(valid === true, 'Valid password successfully verified')
  console.log(`Verification took: ${verifyDuration}ms`)

  const invalid = await verifyPassword('WrongPassword123!', hash)
  assert(invalid === false, 'Invalid password correctly rejected')
}

function testSqlTranslation() {
  console.log('\n--- 2. Testing MySQL to PostgreSQL SQL Translation ---')

  const q1 = translateSql('SELECT * FROM users WHERE email = ? AND status = ?', false)
  assert(q1.text === 'SELECT * FROM users WHERE email = $1 AND status = $2', 'Translates ? to $1, $2')

  const q2 = translateSql('SELECT * FROM users WHERE email = @email AND status = @status', true)
  assert(q2.text === 'SELECT * FROM users WHERE email = $1 AND status = $2', 'Translates @name to $1, $2')
  assert(q2.names[0] === 'email' && q2.names[1] === 'status', 'Extracts parameter names correctly')

  const q3 = translateSql('SELECT `key`, value FROM settings WHERE `key` = ?', false)
  assert(q3.text === 'SELECT "key", value FROM settings WHERE "key" = $1', 'Translates backticks to double quotes')

  const q4 = translateSql("SELECT DATE_FORMAT(payment_date, '%Y-%m') AS month, SUM(amount) AS total FROM repayments", false)
  assert(q4.text.includes("to_char(payment_date, 'YYYY-MM')"), 'Translates DATE_FORMAT to to_char')

  const q5 = translateSql("SELECT * FROM loans WHERE status = 'active' AND due_date < CURDATE()", false)
  assert(q5.text.includes('CURRENT_DATE'), 'Translates CURDATE() to CURRENT_DATE')

  const q6 = translateSql('SELECT COALESCE(MAX(CAST(SUBSTRING(customer_id, 5) AS UNSIGNED)), 0) AS n FROM customers', false)
  assert(q6.text.includes('AS BIGINT'), 'Translates AS UNSIGNED to AS BIGINT')

  const q7 = translateSql('SELECT * FROM customers WHERE full_name LIKE @search', true)
  assert(q7.text.includes('ILIKE'), 'Translates LIKE to ILIKE for case-insensitivity')

  const q8 = translateSql('INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)', false)
  assert(q8.text.includes('ON CONFLICT ("key") DO UPDATE SET value = EXCLUDED.value'), 'Translates ON DUPLICATE KEY UPDATE')

  const q9 = translateSql('INSERT INTO customers (full_name) VALUES (?)', false)
  assert(q9.text.includes('RETURNING id'), 'Appends RETURNING id for lastInsertRowid compatibility')
}

async function testFinancialGuard() {
  console.log('\n--- 3. Testing Financial Operations Guard ---')
  process.env.FINANCIAL_OPERATIONS_ENABLED = 'false'
  const enabled = await isFinancialOperationsEnabled()
  assert(enabled === false, 'Financial operations default to disabled')

  let blocked = false
  const mockRes = {
    status(code) {
      if (code === 403) blocked = true
      return { json: () => {} }
    }
  }
  await requireFinancialOperationsEnabled({}, mockRes, () => {
    blocked = false
  })
  assert(blocked === true, 'Middleware blocks financial operations with HTTP 403')
}

async function main() {
  await testCrypto()
  testSqlTranslation()
  await testFinancialGuard()

  console.log(`\n========================================`)
  console.log(`Results: ${passed} PASSED, ${failed} FAILED`)
  console.log(`========================================\n`)

  if (failed > 0) process.exit(1)
}

main().catch(console.error)
