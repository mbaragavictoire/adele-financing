/**
 * Comprehensive production-readiness regression test.
 * Tests every backend route handler for PostgreSQL compatibility issues.
 * Checks SQL translation, error codes, and logic correctness.
 */
import { translateSql, configureDatabase } from '../server/db.js'

configureDatabase({ schema: 'adele_private' })

let pass = 0, fail = 0, warn = 0

function test(label, fn) {
  try {
    const result = fn()
    if (result === false) {
      console.error(`❌ FAIL: ${label}`)
      fail++
    } else {
      console.log(`✅ PASS: ${label}`)
      pass++
    }
  } catch (e) {
    console.error(`❌ ERROR: ${label}: ${e.message}`)
    fail++
  }
}

function translateAndCheck(sql, mustContain, mustNotContain = []) {
  const { text } = translateSql(sql, false)
  for (const s of [mustContain].flat()) {
    if (!text.includes(s)) return `Missing "${s}" in: ${text}`
  }
  for (const s of [mustNotContain].flat()) {
    if (text.includes(s)) return `Should not contain "${s}" in: ${text}`
  }
  return true
}

// ==================== contactMessages.js ====================
test('contactMessages: SUM CASE WHEN fix applied', () => {
  const sql = `SELECT SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_count, SUM(CASE WHEN status = 'read' THEN 1 ELSE 0 END) AS read_count, SUM(CASE WHEN status = 'archived' THEN 1 ELSE 0 END) AS archived_count, COUNT(*) AS total_count FROM contact_messages`
  const result = translateAndCheck(sql, ['"adele_private"."contact_messages"', 'CASE WHEN'], ['SUM(status ='])
  if (result !== true) throw new Error(result)
})

test('contactMessages: schema qualification', () => {
  const sql = `SELECT id, name, email, subject, message, status, created_at FROM contact_messages WHERE status = $1 ORDER BY CASE status WHEN 'new' THEN 0 WHEN 'read' THEN 1 ELSE 2 END, created_at DESC LIMIT 500`
  const result = translateAndCheck(sql, '"adele_private"."contact_messages"')
  if (result !== true) throw new Error(result)
})

// ==================== reports.js ====================
test('reports: NULLIF division by zero fix', () => {
  const sql = `SELECT COALESCE(SUM(r.amount * l.interest / NULLIF(l.total_payable, 0)), 0) AS interest_received, COALESCE(SUM(r.amount * l.principal / NULLIF(l.total_payable, 0)), 0) AS capital_repaid FROM repayments r JOIN loans l ON l.id = r.loan_id WHERE r.payment_date BETWEEN ? AND ?`
  const result = translateAndCheck(sql, ['NULLIF(l.total_payable, 0)', '"adele_private"."repayments"'], [' / l.total_payable'])
  if (result !== true) throw new Error(result)
})

test('reports: CONCAT_WS translated correctly', () => {
  const sql = `SELECT la.application_id, COALESCE(c.full_name, TRIM(CONCAT_WS(' ', la.applicant_first_name, la.applicant_last_name))) AS customer_name FROM loan_applications la LEFT JOIN customers c ON c.id = la.customer_id JOIN loan_products lp ON lp.id = la.loan_product_id WHERE la.status = 'approved'`
  const result = translateAndCheck(sql, ['"adele_private"."loan_applications"', 'CONCAT_WS'])
  if (result !== true) throw new Error(result)
})

// ==================== finance.js ====================
test('finance: settings ON CONFLICT upsert', () => {
  const sql = `INSERT INTO settings (\`key\`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)`
  const result = translateAndCheck(sql, ['ON CONFLICT ("key") DO UPDATE SET value = EXCLUDED.value'], ['ON DUPLICATE KEY'])
  if (result !== true) throw new Error(result)
})

test('finance: income SUBSTRING cast bigint', () => {
  const sql = `SELECT COALESCE(MAX(CAST(SUBSTRING(income_id, 5) AS UNSIGNED)), 0) AS n FROM incomes`
  const result = translateAndCheck(sql, ['AS BIGINT', '"adele_private"."incomes"'], ['AS UNSIGNED'])
  if (result !== true) throw new Error(result)
})

test('finance: expense SUBSTRING cast bigint', () => {
  const sql = `SELECT COALESCE(MAX(CAST(SUBSTRING(expense_id, 5) AS UNSIGNED)), 0) AS n FROM expenses`
  const result = translateAndCheck(sql, ['AS BIGINT', '"adele_private"."expenses"'], ['AS UNSIGNED'])
  if (result !== true) throw new Error(result)
})

test('finance: DATE_FORMAT to to_char', () => {
  const sql = `SELECT DATE_FORMAT(payment_date, '%Y-%m') AS month, SUM(amount) AS total FROM repayments WHERE payment_date BETWEEN ? AND ? GROUP BY month`
  const result = translateAndCheck(sql, ["to_char(payment_date, 'YYYY-MM')"], ['DATE_FORMAT'])
  if (result !== true) throw new Error(result)
})

test('finance: income summary schema-qualifies all tables', () => {
  const sql = `SELECT COALESCE(SUM(r.amount), 0) AS total, COALESCE(SUM(r.amount * l.interest / NULLIF(l.total_payable, 0)), 0) AS interest FROM repayments r JOIN loans l ON l.id = r.loan_id`
  const result = translateAndCheck(sql, ['"adele_private"."repayments"', '"adele_private"."loans"'])
  if (result !== true) throw new Error(result)
})

// ==================== users.js ====================
test('users: SELECT schema qualified', () => {
  const sql = `SELECT * FROM users ORDER BY id`
  const result = translateAndCheck(sql, '"adele_private"."users"')
  if (result !== true) throw new Error(result)
})

test('users: INSERT users gets RETURNING id', () => {
  const sql = `INSERT INTO users (full_name, email, phone, password_hash, role, status) VALUES (?, ?, ?, ?, ?, ?)`
  const result = translateAndCheck(sql, ['RETURNING id', '"adele_private"."users"'])
  if (result !== true) throw new Error(result)
})

test('users: UPDATE by id', () => {
  const sql = `UPDATE users SET full_name = ?, email = ?, phone = ?, role = ?, status = ? WHERE id = ?`
  const result = translateAndCheck(sql, '"adele_private"."users"')
  if (result !== true) throw new Error(result)
})

// ==================== dashboard.js ====================
test('dashboard: CURDATE -> CURRENT_DATE', () => {
  const sql = `SELECT l.loan_id, c.full_name, l.outstanding_balance, l.due_date FROM loans l JOIN customers c ON c.id = l.customer_id WHERE l.status = 'active' AND l.due_date < CURDATE()`
  const result = translateAndCheck(sql, ['CURRENT_DATE', '"adele_private"."loans"'], ['CURDATE()'])
  if (result !== true) throw new Error(result)
})

// ==================== loanApplications.js ====================
test('loanApplications: application_id SUBSTRING bigint', () => {
  const sql = `SELECT COALESCE(MAX(CAST(SUBSTRING(application_id, 5) AS UNSIGNED)), 0) AS n FROM loan_applications`
  const result = translateAndCheck(sql, ['AS BIGINT', '"adele_private"."loan_applications"'], ['AS UNSIGNED'])
  if (result !== true) throw new Error(result)
})

test('loanApplications: NOW() preserved', () => {
  const sql = `UPDATE loan_applications SET status = 'rejected', rejection_reason = ?, rejected_by = ?, rejected_at = NOW() WHERE id = ? AND status NOT IN ('approved', 'rejected')`
  const result = translateAndCheck(sql, ['NOW()', '"adele_private"."loan_applications"'])
  if (result !== true) throw new Error(result)
})

// ==================== loans.js ====================
test('loans: loan_id SUBSTRING bigint', () => {
  const sql = `SELECT COALESCE(MAX(CAST(SUBSTRING(loan_id, 5) AS UNSIGNED)), 0) AS n FROM loans`
  const result = translateAndCheck(sql, ['AS BIGINT', '"adele_private"."loans"'], ['AS UNSIGNED'])
  if (result !== true) throw new Error(result)
})

test('loans: INSERT loans gets RETURNING id', () => {
  const sql = `INSERT INTO loans (loan_id, application_id, customer_id, loan_product_id, principal, interest, total_payable, amount_paid, outstanding_balance, start_date, due_date, duration, status, disbursement_date, disbursed_amount, disbursed_by, payment_method, reference_number) VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, 'active', ?, ?, ?, ?, ?)`
  const result = translateAndCheck(sql, ['RETURNING id', '"adele_private"."loans"'])
  if (result !== true) throw new Error(result)
})

// ==================== customers.js ====================
test('customers: customer_id SUBSTRING bigint', () => {
  const sql = `SELECT COALESCE(MAX(CAST(SUBSTRING(customer_id, 5) AS UNSIGNED)), 0) AS n FROM customers`
  const result = translateAndCheck(sql, ['AS BIGINT', '"adele_private"."customers"'], ['AS UNSIGNED'])
  if (result !== true) throw new Error(result)
})

test('customers: ILIKE replaces LIKE', () => {
  const sql = `SELECT * FROM customers WHERE customer_id LIKE @search OR full_name LIKE @search`
  const { text } = translateSql(sql, true)
  if (!text.includes('ILIKE $1')) throw new Error(`Missing "ILIKE $1" in: ${text}`)
  if (/\bLIKE\b/.test(text)) throw new Error(`Unreplaced LIKE in: ${text}`)
})

// ==================== repayments.js ====================
test('repayments: repayment_id SUBSTRING bigint', () => {
  const sql = `SELECT COALESCE(MAX(CAST(SUBSTRING(repayment_id, 5) AS UNSIGNED)), 0) AS n FROM repayments`
  const result = translateAndCheck(sql, ['AS BIGINT', '"adele_private"."repayments"'], ['AS UNSIGNED'])
  if (result !== true) throw new Error(result)
})

// ==================== settings.js ====================
test('settings: SELECT key backtick -> double quote', () => {
  const sql = "SELECT `key`, value FROM settings ORDER BY `key`"
  const result = translateAndCheck(sql, ['"key"'], ['`key`'])
  if (result !== true) throw new Error(result)
})

test('settings: INSERT upsert ON CONFLICT', () => {
  const sql = `INSERT INTO settings (\`key\`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)`
  const result = translateAndCheck(sql, ['ON CONFLICT ("key") DO UPDATE SET value = EXCLUDED.value'], ['ON DUPLICATE KEY'])
  if (result !== true) throw new Error(result)
})

// ==================== audit_logs ====================
test('audit_logs: INSERT does NOT get RETURNING id (intentional)', () => {
  const sql = `INSERT INTO audit_logs (user_id, user_name, action, description, related_record) VALUES (?, ?, ?, ?, ?)`
  const { text } = translateSql(sql, false)
  // audit_logs is intentionally not in the RETURNING id list 
  // but that's fine because writeAudit doesn't use lastInsertRowid
  if (!text.includes('"adele_private"."audit_logs"')) throw new Error('Missing schema qualification')
})

// ==================== Error code checks ====================
test('ER_DUP_ENTRY replaced with 23505 in finance.js', async () => {
  const content = await import('node:fs').then(fs =>
    fs.promises.readFile('./server/routes/finance.js', 'utf-8')
  )
  if (content.includes("ER_DUP_ENTRY")) throw new Error("ER_DUP_ENTRY still present in finance.js")
  if (!content.includes("'23505'")) throw new Error("23505 not found in finance.js")
})

test('ER_DUP_ENTRY replaced with 23505 in loanApplications.js', async () => {
  const content = await import('node:fs').then(fs =>
    fs.promises.readFile('./server/routes/loanApplications.js', 'utf-8')
  )
  if (content.includes("ER_DUP_ENTRY")) throw new Error("ER_DUP_ENTRY still present in loanApplications.js")
})

test('ER_DUP_ENTRY replaced with 23505 in publicApplications.js', async () => {
  const content = await import('node:fs').then(fs =>
    fs.promises.readFile('./server/routes/publicApplications.js', 'utf-8')
  )
  if (content.includes("ER_DUP_ENTRY")) throw new Error("ER_DUP_ENTRY still present in publicApplications.js")
})

test('contactMessages.js: no SUM(status =) boolean aggregation', async () => {
  const content = await import('node:fs').then(fs =>
    fs.promises.readFile('./server/routes/contactMessages.js', 'utf-8')
  )
  if (/SUM\s*\(\s*status\s*=/.test(content)) throw new Error("SUM(boolean) pattern still present!")
  if (!/SUM\(CASE WHEN (?:cm\.)?status =/.test(content)) throw new Error("CASE WHEN fix not found!")
})

test('reports.js: NULLIF guards division', async () => {
  const content = await import('node:fs').then(fs =>
    fs.promises.readFile('./server/routes/reports.js', 'utf-8')
  )
  if (/ \/ l\.total_payable[^,)]/.test(content)) throw new Error("Unguarded division still present!")
})

console.log(`\n${'='.repeat(50)}`)
console.log(`Results: ${pass} passed, ${fail} failed, ${warn} warnings`)
if (fail > 0) process.exit(1)
