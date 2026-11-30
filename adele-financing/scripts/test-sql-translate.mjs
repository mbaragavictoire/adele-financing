import { translateSql, configureDatabase } from '../server/db.js'
configureDatabase({ schema: 'adele_private' })

const tests = [
  ['SUM CASE (contactMessages fix)', `SELECT SUM(CASE WHEN status = 'new' THEN 1 ELSE 0 END) AS new_count, COUNT(*) AS total_count FROM contact_messages`],
  ['settings ON DUPLICATE KEY UPDATE', `INSERT INTO settings (\`key\`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)`],
  ['incomes schema qualify', `SELECT COALESCE(SUM(amount), 0) AS s FROM incomes`],
  ['users schema qualify', `SELECT * FROM users ORDER BY id`],
  ['SUBSTRING cast bigint', `SELECT COALESCE(MAX(CAST(SUBSTRING(customer_id, 5) AS UNSIGNED)), 0) AS n FROM customers`],
  ['NULLIF division', `SELECT COALESCE(SUM(r.amount * l.interest / NULLIF(l.total_payable, 0)), 0) AS interest FROM repayments r JOIN loans l ON l.id = r.loan_id`],
  ['DATE_FORMAT translation', `SELECT DATE_FORMAT(payment_date, '%Y-%m') AS month FROM repayments`],
  ['CURDATE translation', `SELECT * FROM loans WHERE due_date < CURDATE()`],
  ['INSERT users RETURNING id', `INSERT INTO users (full_name, email, password_hash, role, status) VALUES (?, ?, ?, ?, ?)`],
  ['INSERT audit_logs no RETURNING id', `INSERT INTO audit_logs (user_id, user_name, action, description, related_record) VALUES (?, ?, ?, ?, ?)`],
  ['INSERT sessions no RETURNING id', `INSERT INTO sessions (id, user_id, created_at, last_seen_at, absolute_expires_at, idle_expires_at, ip, user_agent) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`],
]

console.log('\n=== SQL Translation Tests ===\n')
let pass = 0, fail = 0
for (const [label, sql] of tests) {
  try {
    const { text } = translateSql(sql, false)
    console.log(`✅ ${label}`)
    console.log(`   Input:  ${sql.slice(0, 80)}`)
    console.log(`   Output: ${text.slice(0, 100)}\n`)
    pass++
  } catch (e) {
    console.error(`❌ ${label}: ${e.message}\n`)
    fail++
  }
}
console.log(`\nResults: ${pass} passed, ${fail} failed`)
