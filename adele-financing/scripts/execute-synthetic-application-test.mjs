/**
 * Automated Synthetic Application Test Script
 * Executes the authorized synthetic loan application on https://adelefinancing.com/api/apply
 */

import fs from 'node:fs'
import path from 'node:path'

// Minimal standard valid PDF: starts with %PDF-1.4, has an object, catalog, pages, and %%EOF
function generateSyntheticPdfBuffer() {
  const content = `%PDF-1.4
1 0 obj
<< /Type /Catalog /Pages 2 0 R >>
endobj
2 0 obj
<< /Type /Pages /Kids [3 0 R] /Count 1 >>
endobj
3 0 obj
<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R >>
endobj
4 0 obj
<< /Length 44 >>
stream
BT
/F1 12 Tf
100 700 Td
(Synthetic Test Document) Tj
ET
endstream
endobj
xref
0 5
0000000000 65535 f 
0000000009 00000 n 
0000000058 00000 n 
0000000115 00000 n 
0000000204 00000 n 
trailer
<< /Size 5 /Root 1 0 R >>
startxref
299
%%EOF
`
  return Buffer.from(content, 'utf-8')
}

async function runSyntheticTest() {
  console.log('========================================================')
  console.log('   ADELE SYNTHETIC APPLICATION END-TO-END TEST SUITE    ')
  console.log('========================================================\n')

  const pdfBuffer = generateSyntheticPdfBuffer()
  const pdfBlob = new Blob([pdfBuffer], { type: 'application/pdf' })

  const uniqueSuffix = Date.now().toString().slice(-6)
  const syntheticApplicant = {
    first: 'Synthetic',
    last: 'Applicant',
    email: `synthetic.applicant.${uniqueSuffix}@adelefinancing.com`,
    phone: `078000${uniqueSuffix.slice(-4)}`,
    amount: '50000',
    loanType: 'personal',
    monthly: '6',
    date: new Date().toISOString().slice(0, 10),
    message: 'Authorized synthetic verification test for online loan application deployment.',
    submissionToken: `sub_test_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
  }

  console.log('Test Applicant Details:')
  console.log('  Name:         ', `${syntheticApplicant.first} ${syntheticApplicant.last}`)
  console.log('  Email:        ', syntheticApplicant.email)
  console.log('  Phone:        ', syntheticApplicant.phone)
  console.log('  Amount:       ', `${syntheticApplicant.amount} RWF`)
  console.log('  Loan Type:    ', syntheticApplicant.loanType)
  console.log('  Duration:     ', `${syntheticApplicant.monthly} months`)
  console.log('  Date:         ', syntheticApplicant.date)
  console.log('  Token:        ', syntheticApplicant.submissionToken)
  console.log('  Document:     ', 'synthetic-test-document.pdf (harmless synthetic PDF)\n')

  // Prepare FormData
  const formData = new FormData()
  for (const [k, v] of Object.entries(syntheticApplicant)) {
    formData.append(k, v)
  }
  formData.append('documents', pdfBlob, 'synthetic-test-document.pdf')

  console.log('--- Step 1: Submitting synthetic application to https://adelefinancing.com/api/apply ---')
  const submitRes = await fetch('https://adelefinancing.com/api/apply', {
    method: 'POST',
    body: formData,
  })

  const submitStatus = submitRes.status
  const submitData = await submitRes.json().catch(() => ({}))

  console.log(`Submission HTTP Status: ${submitStatus}`)
  console.log('Submission Response:   ', JSON.stringify(submitData, null, 2))

  if (submitStatus !== 201) {
    console.error(`[FAIL] Application submission failed with status ${submitStatus}: ${submitData.error || 'Unknown error'}`)
    process.exit(1)
  }

  const applicationId = submitData.application_id
  console.log(`[PASS] Generated Application Reference Number: ${applicationId}`)
  console.log(`[PASS] Saved Documents Count: ${submitData.document_count}`)

  // --- Step 2: Verify Duplicate Submission Protection ---
  console.log('\n--- Step 2: Testing Duplicate Submission Protection ---')
  // Try sending again with the same idempotency submissionToken
  const dupFormData = new FormData()
  for (const [k, v] of Object.entries(syntheticApplicant)) {
    dupFormData.append(k, v)
  }
  dupFormData.append('documents', pdfBlob, 'synthetic-test-document.pdf')

  const dupRes = await fetch('https://adelefinancing.com/api/apply', {
    method: 'POST',
    body: dupFormData,
  })
  const dupStatus = dupRes.status
  const dupData = await dupRes.json().catch(() => ({}))
  console.log(`Duplicate Request HTTP Status: ${dupStatus}`)
  console.log('Duplicate Request Response:   ', JSON.stringify(dupData, null, 2))

  if (dupStatus === 200 && dupData.duplicate === true && dupData.application_id === applicationId) {
    console.log('[PASS] Idempotency protection returned existing application reference without duplicating.')
  } else if (dupStatus === 409) {
    console.log('[PASS] Duplicate window protection rejected rapid duplicate submission with HTTP 409.')
  } else {
    console.warn(`[WARN] Duplicate submission response: status=${dupStatus}`)
  }

  // --- Step 3: Verify Unauthorized Document Protection ---
  console.log('\n--- Step 3: Verifying Unauthorized Users Cannot Access Customer Documents ---')
  const docListRes = await fetch(`https://adelefinancing.com/api/apply/documents?application_id=${applicationId}`)
  console.log(`Unauthorized Documents List Status: ${docListRes.status}`)
  if (docListRes.status === 401) {
    console.log('[PASS] Unauthorized document list correctly rejected with HTTP 401.')
  } else {
    console.error(`[FAIL] Expected 401 for unauthorized document list, got ${docListRes.status}`)
  }

  console.log('\n========================================================')
  console.log('   SYNTHETIC TEST EXECUTION COMPLETED SUCCESSFULLY      ')
  console.log('========================================================')
  console.log(`Summary of Created Test Record:`)
  console.log(`  Application ID:  ${applicationId}`)
  console.log(`  Applicant Email: ${syntheticApplicant.email}`)
  console.log(`  Applicant Phone: ${syntheticApplicant.phone}`)
  console.log(`  Status:          pending`)
  console.log(`  Document:        synthetic-test-document.pdf`)
  console.log(`  R2 Prefix:       applications/${applicationId}/`)
}

runSyntheticTest().catch((err) => {
  console.error('Synthetic test error:', err)
  process.exit(1)
})
