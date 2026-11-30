const origins = [
  'https://adelefinancing.com',
  'https://www.adelefinancing.com',
]

console.log('=== Production Live Deployment Verification ===\n')

for (const origin of origins) {
  console.log(`Checking ${origin}...`)
  
  // 1. Health endpoint
  try {
    const healthRes = await fetch(`${origin}/api/health`)
    const health = await healthRes.json()
    console.log(`  [${healthRes.status}] /api/health -> status: ${health.status}, database: ${health.database}`)
  } catch (err) {
    console.error(`  [FAIL] /api/health error: ${err.message}`)
  }

  // 2. Public Loan Products endpoint
  try {
    const prodRes = await fetch(`${origin}/api/loan-products/public`)
    const prodData = await prodRes.json()
    console.log(`  [${prodRes.status}] /api/loan-products/public -> active products count: ${prodData.loanProducts?.length ?? 0}`)
    if (prodData.loanProducts && prodData.loanProducts.length > 0) {
      console.log(`    Products in DB:`, prodData.loanProducts.map(p => `${p.name} (id:${p.id}, rate:${p.interest_rate}%, ${p.min_duration}-${p.max_duration}m)`).join(', '))
    } else {
      console.log(`    (No products yet created - Super Admin can now create them from admin dashboard)`)
    }
  } catch (err) {
    console.error(`  [FAIL] /api/loan-products/public error: ${err.message}`)
  }

  // 3. Online application status endpoint
  try {
    const statusRes = await fetch(`${origin}/api/apply/status`)
    const statusData = await statusRes.json()
    console.log(`  [${statusRes.status}] /api/apply/status -> enabled: ${statusData.applications_enabled}`)
  } catch (err) {
    console.error(`  [FAIL] /api/apply/status error: ${err.message}`)
  }

  // 4. Frontend root and pages
  try {
    const rootRes = await fetch(`${origin}/`)
    console.log(`  [${rootRes.status}] / -> content-type: ${rootRes.headers.get('content-type')}`)
    const applyRes = await fetch(`${origin}/apply`)
    console.log(`  [${applyRes.status}] /apply -> content-type: ${applyRes.headers.get('content-type')}`)
    const lpRes = await fetch(`${origin}/loan-products`)
    console.log(`  [${lpRes.status}] /loan-products -> content-type: ${lpRes.headers.get('content-type')}`)
  } catch (err) {
    console.error(`  [FAIL] Frontend route error: ${err.message}`)
  }

  console.log('')
}
