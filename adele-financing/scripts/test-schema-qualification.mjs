import { configureDatabase, translateSql } from '../server/db.js'

console.log('Testing translateSql with and without schema...')

// 1. Unset schema (default in tests)
configureDatabase({ schema: null })
const q1 = translateSql('SELECT * FROM users WHERE email = ?', false)
console.log('Default schema q1:', q1.text)
if (q1.text !== 'SELECT * FROM users WHERE email = $1') {
  console.error('FAIL: q1 should not have schema prefix when schema is not configured')
  process.exit(1)
}

// 2. With adele_private schema
configureDatabase({ schema: 'adele_private' })
const q2 = translateSql('SELECT * FROM users WHERE email = ?', false)
console.log('adele_private schema q2:', q2.text)
if (q2.text !== 'SELECT * FROM "adele_private"."users" WHERE email = $1') {
  console.error('FAIL: q2 should have "adele_private"."users"')
  process.exit(1)
}

// 3. Test INSERT with RETURNING id
const q3 = translateSql('INSERT INTO contact_messages (name, email) VALUES (?, ?)', false)
console.log('INSERT q3:', q3.text)
if (!q3.text.includes('"adele_private"."contact_messages"') || !q3.text.endsWith('RETURNING id')) {
  console.error('FAIL: q3 should have schema and RETURNING id')
  process.exit(1)
}

// 4. Test JOIN query
const q4 = translateSql(
  'SELECT * FROM loans l JOIN loan_applications la ON la.id = l.application_id',
  false,
)
console.log('JOIN q4:', q4.text)
if (
  !q4.text.includes('FROM "adele_private"."loans" l') ||
  !q4.text.includes('JOIN "adele_private"."loan_applications" la')
) {
  console.error('FAIL: q4 should qualify both tables')
  process.exit(1)
}

// 5. Test ON CONFLICT
const q5 = translateSql(
  'INSERT INTO settings (`key`, value) VALUES (?, ?) ON DUPLICATE KEY UPDATE value = VALUES(value)',
  false,
)
console.log('ON CONFLICT q5:', q5.text)
if (
  !q5.text.includes('"adele_private"."settings"') ||
  !q5.text.includes('ON CONFLICT ("key") DO UPDATE')
) {
  console.error('FAIL: q5 should handle settings with ON CONFLICT')
  process.exit(1)
}

// Reset schema for other tests
configureDatabase({ schema: null })
console.log('All translateSql tests PASSED!')
