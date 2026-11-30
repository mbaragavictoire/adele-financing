/**
 * Synthetic Regression & PostgreSQL Integration Test for Online Loan Applications.
 * Uses strictly synthetic data and mocked DB/HTTP calls — no production writes.
 */
import assert from 'node:assert/strict'
import { translateSql, configureDatabase } from '../server/db.js'
import { isFinancialOperationsEnabled, configureWorkerEnv } from '../server/financialGuard.js'
import { sendApplicationConfirmationEmail, sendStaffNewApplicationEmail } from '../server/email.js'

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

await runTest('SQL: loan_applications INSERT with idempotency_key translates for adele_private', () => {
  const sql = `INSERT INTO loan_applications
    (application_id, customer_id, loan_product_id, requested_amount, duration, purpose,
     application_date, status, applicant_first_name, applicant_last_name,
     applicant_email, applicant_phone, idempotency_key)
   VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."loan_applications"'))
  assert.ok(text.includes('RETURNING id'))
  assert.ok(text.includes('$12'))
})

await runTest('SQL: application_documents INSERT with storage_backend and file_data translates for adele_private', () => {
  const sql = `INSERT INTO application_documents
    (application_id, file_name, file_path, mime_type, size, storage_backend, file_data)
   VALUES (?, ?, ?, ?, ?, ?, ?)`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."application_documents"'))
  assert.ok(text.includes('$7'))
})

await runTest('SQL: loanApplications paginated listing with document_count translates for adele_private', () => {
  const sql = `SELECT la.*, lp.name AS product_name,
    (SELECT COUNT(*) FROM application_documents ad WHERE ad.application_id = la.application_id) AS document_count
    FROM loan_applications la
    LEFT JOIN customers c ON c.id = la.customer_id
    JOIN loan_products lp ON lp.id = la.loan_product_id
    WHERE la.status = @status
    ORDER BY la.created_at DESC LIMIT @limit OFFSET @offset`
  const { text, names } = translateSql(sql, true)
  assert.ok(text.includes('"adele_private"."loan_applications"'))
  assert.ok(text.includes('"adele_private"."application_documents"'))
  assert.ok(text.includes('"adele_private"."customers"'))
  assert.ok(text.includes('"adele_private"."loan_products"'))
  assert.deepEqual(names, ['status', 'limit', 'offset'])
})

await runTest('SQL: duplicate window check translates cleanly', () => {
  const sql = `SELECT application_id FROM loan_applications
    WHERE applicant_phone = ? AND loan_product_id = ? AND requested_amount = ? AND created_at > ?
    ORDER BY id DESC LIMIT 1`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."loan_applications"'))
  assert.ok(text.includes('$4'))
})

await runTest('Security: findOrCreateCustomer leaves existing customer records strictly immutable', async () => {
  const { findOrCreateCustomer } = await import('../server/routes/publicApplications.js')
  let updateCalled = false
  const mockDb = {
    async queryAll() {
      // Returns an existing customer with empty email and gender
      return [{
        id: 42,
        customer_id: 'CUS-0042',
        full_name: 'Existing Customer',
        phone_number: '+250788111222',
        email: null,
        gender: null,
      }]
    },
    async run() {
      updateCalled = true
      return { changes: 1 }
    },
    async queryOne() {
      return null
    }
  }

  const result = await findOrCreateCustomer(
    {
      first: 'Applicant',
      last: 'Name',
      email: 'newemail@example.com',
      phone: '0788111222',
      gender: 'Male',
    },
    mockDb,
  )

  assert.equal(result.created, false)
  assert.equal(result.customer.id, 42)
  assert.equal(updateCalled, false, 'Existing customer record must NOT be updated even with previously empty fields')
})

await runTest('Guard: FINANCIAL_OPERATIONS_ENABLED remains false when PUBLIC_APPLICATIONS_ENABLED is true', async () => {
  configureWorkerEnv({
    PUBLIC_APPLICATIONS_ENABLED: 'true',
    FINANCIAL_OPERATIONS_ENABLED: 'false',
  })
  const enabled = await isFinancialOperationsEnabled()
  assert.equal(enabled, false)
})

await runTest('Email: confirmation & staff notifications fail safely when RESEND_API_KEY is unset', async () => {
  const prevKey = process.env.RESEND_API_KEY
  delete process.env.RESEND_API_KEY
  try {
    const res1 = await sendApplicationConfirmationEmail({
      toEmail: 'applicant@example.com',
      applicantName: 'Synthetic Applicant',
      applicationId: 'APP-0001',
      productName: 'Personal Loan',
      applicationDate: '2026-11-30',
    })
    assert.equal(res1.sent, false)
    assert.equal(res1.reason, 'not_configured')

    const res2 = await sendStaffNewApplicationEmail({
      toEmails: ['staff@adelefinancing.com'],
      applicationId: 'APP-0001',
      productName: 'Personal Loan',
      applicationDate: '2026-11-30',
      documentCount: 1,
    })
    assert.equal(res2.sent, false)
    assert.equal(res2.reason, 'not_configured')
  } finally {
    if (prevKey !== undefined) process.env.RESEND_API_KEY = prevKey
  }
})

await runTest('i18n: public-apply.js has en, rw, and fr translations for all Apply.jsx keys', async () => {
  const { default: messages } = await import('../src/i18n/messages/public-apply.js')
  const requiredKeys = [
    'apply.title',
    'apply.subtitle',
    'apply.formTitle',
    'apply.firstName',
    'apply.lastName',
    'apply.email',
    'apply.phone',
    'apply.loanType',
    'apply.amountLabel',
    'apply.dateLabel',
    'apply.uploadNote',
    'apply.uploadCta',
    'apply.uploadHint',
    'apply.remove',
    'apply.periodLabel',
    'apply.monthsOne',
    'apply.monthsMany',
    'apply.submit',
    'apply.submitting',
    'apply.successTitle',
    'apply.referenceLabel',
    'apply.successText',
  ]
  for (const lang of ['en', 'rw', 'fr']) {
    for (const key of requiredKeys) {
      assert.ok(messages[lang]?.[key], `Missing ${lang} translation for ${key}`)
    }
  }
})

console.log(`\nResults: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
