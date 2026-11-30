/**
 * Live Production Verification Script (Non-Mutating)
 * Tests live endpoints on adelefinancing.com and www.adelefinancing.com without inserting records.
 */

const BASE_URLS = [
  'https://adelefinancing.com',
  'https://www.adelefinancing.com',
]

async function run() {
  console.log('========================================================')
  console.log('   ADELE FINANCING LIVE PRODUCTION VERIFICATION SUITE   ')
  console.log('========================================================\n')

  let passed = 0
  let failed = 0

  function assert(condition, desc) {
    if (condition) {
      console.log(`[PASS] ${desc}`)
      passed++
    } else {
      console.error(`[FAIL] ${desc}`)
      failed++
    }
  }

  for (const base of BASE_URLS) {
    console.log(`--- Checking Origin: ${base} ---`)

    // 1. Health endpoint
    const healthRes = await fetch(`${base}/health`)
    const healthData = await healthRes.json().catch(() => ({}))
    assert(healthRes.status === 200, `${base}/health returns HTTP 200`)
    assert(healthData.status === 'healthy', `${base}/health status is 'healthy'`)
    assert(healthData.service === 'adele-financing-api', `${base}/health service is 'adele-financing-api'`)
    assert(healthData.database === 'connected', `${base}/health database is 'connected'`)

    // 2. Static Pages HTML
    const pageRes = await fetch(`${base}/`)
    const pageText = await pageRes.text()
    assert(pageRes.status === 200, `${base}/ returns HTTP 200`)
    assert(pageText.includes('Adele Financing'), `${base}/ contains 'Adele Financing'`)
    assert(!pageText.includes('Online Applications Opening Soon'), `${base}/ has no 'Online Applications Opening Soon' banner`)

    // 3. Apply page HTML
    const applyRes = await fetch(`${base}/apply`)
    const applyText = await applyRes.text()
    assert(applyRes.status === 200, `${base}/apply returns HTTP 200`)
    assert(!applyText.includes('Online Applications Opening Soon'), `${base}/apply has no 'Online Applications Opening Soon' banner`)

    // 4. Document Security (Unauthorized access blocked)
    const docListRes = await fetch(`${base}/api/apply/documents`)
    assert(docListRes.status === 401, `${base}/api/apply/documents returns 401 for unauthenticated request`)

    const docFileRes = await fetch(`${base}/api/apply/documents/9999/file`)
    assert(docFileRes.status === 401, `${base}/api/apply/documents/9999/file returns 401 for unauthenticated request`)

    // 5. Public Application Validation (Testing PUBLIC_APPLICATIONS_ENABLED is true and validation works)
    // 5a. Missing fields
    const emptyPostRes = await fetch(`${base}/api/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    const emptyPostData = await emptyPostRes.json().catch(() => ({}))
    assert(emptyPostRes.status === 400, `${base}/api/apply empty POST rejected with 400`)
    assert(emptyPostData.applications_disabled !== true, `${base}/api/apply applications are NOT disabled`)
    assert(emptyPostData.error?.includes('required'), `${base}/api/apply returns validation error for required fields`)

    // 5b. Honeypot rejection
    const honeypotRes = await fetch(`${base}/api/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ website: 'spambot-trap.com' }),
    })
    assert(honeypotRes.status === 400, `${base}/api/apply honeypot submission rejected with 400`)

    // 5c. Invalid email
    const invalidEmailRes = await fetch(`${base}/api/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        first: 'Jean',
        last: 'Hakizimana',
        email: 'invalid-email-format',
        phone: '0788123456',
      }),
    })
    const invalidEmailData = await invalidEmailRes.json().catch(() => ({}))
    assert(invalidEmailRes.status === 400, `${base}/api/apply invalid email rejected with 400`)
    assert(invalidEmailData.error?.includes('email'), `${base}/api/apply mentions email in error message`)

    // 5d. Invalid phone number
    const invalidPhoneRes = await fetch(`${base}/api/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        first: 'Jean',
        last: 'Hakizimana',
        email: 'jean@example.com',
        phone: '12345',
      }),
    })
    const invalidPhoneData = await invalidPhoneRes.json().catch(() => ({}))
    assert(invalidPhoneRes.status === 400, `${base}/api/apply invalid phone rejected with 400`)
    assert(invalidPhoneData.error?.includes('phone'), `${base}/api/apply mentions phone in error message`)

    // 5e. Loan amount below minimum
    const invalidAmountRes = await fetch(`${base}/api/apply`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        first: 'Jean',
        last: 'Hakizimana',
        email: 'jean@example.com',
        phone: '0788123456',
        amount: 500,
      }),
    })
    const invalidAmountData = await invalidAmountRes.json().catch(() => ({}))
    assert(invalidAmountRes.status === 400, `${base}/api/apply loan amount < 1000 rejected with 400`)
    assert(invalidAmountData.error?.includes('1,000'), `${base}/api/apply mentions 1,000 RWF minimum`)

    // 6. Financial Operations Guard (Must return 403 Forbidden)
    const financeRes = await fetch(`${base}/api/finance/income`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: 1000, description: 'Test' }),
    })
    const financeData = await financeRes.json().catch(() => ({}))
    assert(financeRes.status === 403, `${base}/api/finance/income returns 403 Forbidden`)
    assert(financeData.financial_operations_disabled === true, `${base}/api/finance/income flags financial_operations_disabled=true`)

    // 7. Auth Login Endpoint Active
    const authRes = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: 'nonexistent@example.com', password: 'FakePassword123!' }),
    })
    assert(authRes.status === 401, `${base}/api/auth/login responds with 401 for invalid credentials (endpoint active)`)

    // 8. Contact Message Submission Validation
    const contactRes = await fetch(`${base}/api/contact`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
    })
    assert(contactRes.status === 400, `${base}/api/contact empty POST rejected with 400 (contact endpoint active)`)

    console.log('')
  }

  console.log('========================================================')
  console.log(`LIVE VERIFICATION RESULTS: ${passed} PASSED, ${failed} FAILED`)
  console.log('========================================================\n')

  if (failed > 0) process.exit(1)
}

run().catch((err) => {
  console.error('Live verification error:', err)
  process.exit(1)
})
