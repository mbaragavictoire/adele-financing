import { Router } from 'express'
import multer from 'multer'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import crypto from 'node:crypto'
import { queryAll, queryOne, run, withTransaction } from '../db.js'
import { requireAuth, requireRole, handleError } from '../auth.js'
import { writeAudit, genId, isValidRwPhone, rwPhoneFull } from '../utils.js'
import { getWorkerEnv } from '../financialGuard.js'
import { clientIp } from '../rateLimit.js'
import { sendApplicationConfirmationEmail, sendStaffNewApplicationEmail } from '../email.js'

function getSafeDirname() {
  if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url.startsWith('file:')) {
    try {
      return path.dirname(fileURLToPath(import.meta.url))
    } catch {
      // Fallback for runtimes without file:// import.meta.url
    }
  }
  if (typeof process !== 'undefined' && typeof process.cwd === 'function') {
    return process.cwd()
  }
  return '/'
}

const __dirname = getSafeDirname()
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads', 'applications')
const isWorkers = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers'
if (!isWorkers && typeof fs.mkdirSync === 'function') {
  try {
    fs.mkdirSync(UPLOAD_DIR, { recursive: true })
  } catch {
    // Non-fatal in read-only or serverless runtimes
  }
}

const router = Router()

const upload = multer({
  storage: isWorkers
    ? multer.memoryStorage()
    : multer.diskStorage({
        destination: UPLOAD_DIR,
        filename: (req, file, cb) => {
          const ext = path.extname(file.originalname).toLowerCase() || '.pdf'
          cb(null, `${Date.now()}-${crypto.randomUUID()}${ext}`)
        },
      }),
  limits: { fileSize: 10 * 1024 * 1024, files: 5, fieldSize: 64 * 1024 },
  fileFilter: (req, file, cb) => {
    // Both conditions are required. The previous OR let a client send
    // Content-Type: text/html with a .pdf filename and have it accepted, then
    // stored and later replayed from this origin as an HTML document.
    const namedPdf = file.originalname.toLowerCase().endsWith('.pdf')
    const ok = file.mimetype === 'application/pdf' && namedPdf
    cb(ok ? null : new Error('Only PDF documents are allowed.'), ok)
  },
})

/**
 * Confirms the bytes really are a PDF (checks %PDF- header and %%EOF marker).
 * Works for both in-memory buffers (Cloudflare Workers) and disk files (Node.js).
 */
async function readUploadedBytes(file) {
  if (file?.buffer && Buffer.isBuffer(file.buffer)) {
    return file.buffer
  }
  if (file?.path) {
    return fs.promises.readFile(file.path)
  }
  return null
}

async function assertRealPdf(file) {
  try {
    const buf = await readUploadedBytes(file)
    if (!buf || buf.length < 8) return false
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return false
    const tailStart = Math.max(0, buf.length - 2048)
    const tail = buf.subarray(tailStart).toString('latin1')
    return tail.includes('%%EOF')
  } catch {
    return false
  }
}

function sanitizeFilename(name) {
  const base = path.basename(String(name || 'document.pdf'))
  // eslint-disable-next-line no-control-regex
  const cleaned = base.replace(/[\u0000-\u001F\u007F<>:"/\\|?*]/g, '_').trim()
  return (cleaned || 'document.pdf').slice(0, 255)
}

const LOAN_TYPE_TO_PRODUCT = {
  personal: 'Personal Loan',
  sme: 'Business Loan',
  business: 'Business Loan',
  salary: 'Salary Loan',
  agricultural: 'Agricultural Loan',
  asset: 'Asset Financing',
  'working-capital': 'Working Capital Loan',
  working_capital: 'Working Capital Loan',
  'school-fees': 'School Fees Loan',
  school_fees: 'School Fees Loan',
  emergency: 'Emergency Loan',
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const RATE_MAX = 5
const RATE_WINDOW_MS = 60 * 60 * 1000
const recentSubmissionsByIp = new Map()

function allowApplicationSubmission(ip) {
  const now = Date.now()
  const times = (recentSubmissionsByIp.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS)
  if (times.length >= RATE_MAX) {
    recentSubmissionsByIp.set(ip, times)
    return false
  }
  times.push(now)
  recentSubmissionsByIp.set(ip, times)
  return true
}
const defaultDb = { queryAll, queryOne, run }
let customerCreationQueue = Promise.resolve()

async function findExistingCustomer(normalizedPhone, emailValue, db = defaultDb) {
  const conditions = ['phone_number = ?']
  const params = [normalizedPhone]
  if (emailValue) {
    conditions.push('LOWER(email) = LOWER(?)')
    params.push(emailValue)
  }

  const matches = await db.queryAll(
    `SELECT * FROM customers
     WHERE ${conditions.join(' OR ')}
     ORDER BY id`,
    params,
  )
  if (matches.length > 1) {
    const error = new Error(
      'The applicant phone number and email match different customer records. Resolve the identity conflict before approval.',
    )
    error.code = 'CUSTOMER_IDENTITY_CONFLICT'
    error.statusCode = 409
    throw error
  }
  return matches[0] || null
}

export function findOrCreateCustomer(args, db = defaultDb) {
  const operation = customerCreationQueue.then(() => findOrCreateCustomerNow(args, db))
  customerCreationQueue = operation.catch(() => {})
  return operation
}

async function findOrCreateCustomerNow({
  first,
  last,
  email,
  phone,
  gender = '',
  amount = 0,
  duration = 0,
  applicationDate = null,
} = {}, db = defaultDb) {
  const firstName = String(first ?? '').trim()
  const lastName = String(last ?? '').trim()
  const fullName = `${firstName} ${lastName}`.trim()
  const emailValue = String(email ?? '').trim()
  const phoneValue = String(phone ?? '').trim()
  const normalizedPhone = phoneValue ? rwPhoneFull(phoneValue) : ''

  if (!fullName) throw new Error('Applicant full name is required.')
  if (!normalizedPhone) throw new Error('Applicant phone number is required.')

  const amountValue = Number.isFinite(Number(amount)) ? Number(amount) : 0
  const durationValue = Number.isFinite(Number(duration)) ? Math.trunc(Number(duration)) : 0

  const existing = await findExistingCustomer(normalizedPhone, emailValue, db)

  if (existing) {
    // Existing customer records are strictly immutable: public applicants must
    // not modify any existing customer information, including previously empty
    // email or gender fields. Unverified identity matches must be reviewed by
    // authorized staff before approval/linking.
    return { customer: existing, created: false }
  }

  const registrationDateValue = String(applicationDate ?? '').trim()
  const registration_date = /^\d{4}-\d{2}-\d{2}$/.test(registrationDateValue)
    ? registrationDateValue
    : new Date().toISOString().slice(0, 10)

  // Only fields that exist in customers are copied. Application-only fields
  // remain on loan_applications and are never inserted into customer records.
  for (let attempt = 0; attempt < 5; attempt++) {
    const max = await db.queryOne(
      `SELECT COALESCE(MAX(CAST(SUBSTRING(customer_id, 5) AS UNSIGNED)), 0) AS n FROM customers`,
    )
    // genId adds one to the supplied sequence number.
    const customer_id = genId('CUS', Number(max.n))

    try {
      const info = await db.run(
        `INSERT INTO customers
          (customer_id, full_name, phone_number, gender, email, amount, duration, status, registration_date)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', ?)`,
        [
          customer_id,
          fullName,
          normalizedPhone,
          String(gender ?? '').trim(),
          emailValue || null,
          Math.max(0, amountValue),
          Math.max(0, durationValue),
          registration_date,
        ],
      )
      const customer = await db.queryOne('SELECT * FROM customers WHERE id = ?', [info.lastInsertRowid])
      if (!customer) throw new Error('Customer could not be read after creation.')
      return { customer, created: true }
    } catch (e) {
      if (e?.code === '23505') continue
      throw e
    }
  }

  throw new Error('Could not allocate a unique customer reference. Please try again.')
}

export async function resolveProduct({ loanProductId, loanType, amount }) {
  const amountValue = Number(amount)
  let product = null

  // 1. By ID if provided
  if (loanProductId !== undefined && loanProductId !== null && String(loanProductId).trim() !== '') {
    product = await queryOne(
      "SELECT * FROM loan_products WHERE id = ? AND status = 'active' LIMIT 1",
      [Number(loanProductId)],
    )
  }

  // 2. By name or code mapping
  if (!product && loanType) {
    const rawType = String(loanType).trim()
    const mappedName = LOAN_TYPE_TO_PRODUCT[rawType] || rawType
    product = await queryOne(
      "SELECT * FROM loan_products WHERE (LOWER(name) = LOWER(?) OR LOWER(name) = LOWER(?)) AND status = 'active' ORDER BY id LIMIT 1",
      [mappedName, rawType],
    )
  }

  // 3. Fallback: match by amount if only active product or best fit
  if (!product && Number.isFinite(amountValue) && amountValue > 0) {
    product = await queryOne(
      `SELECT * FROM loan_products
       WHERE status = 'active' AND min_amount <= ?
         AND (max_amount = 0 OR max_amount >= ?)
       ORDER BY min_amount DESC LIMIT 1`,
      [amountValue, amountValue],
    )
  }

  return product
}

// Backwards-compatibility alias
export async function findProduct(loanType, amount) {
  return resolveProduct({ loanType, amount })
}

const MAX_TOTAL_UPLOAD_BYTES = 25 * 1024 * 1024

async function validateUploadedFiles(files) {
  if (!files || files.length === 0) return
  let totalBytes = 0
  for (const f of files) {
    totalBytes += Number(f.size || f.buffer?.length || 0)
    if (totalBytes > MAX_TOTAL_UPLOAD_BYTES) {
      for (const item of files) {
        if (item.path) await fs.promises.unlink(item.path).catch(() => {})
      }
      const err = new Error('Total uploaded documents size cannot exceed 25 MB.')
      err.statusCode = 400
      throw err
    }
    const ok = await assertRealPdf(f)
    if (!ok) {
      // Remove any invalid disk files immediately
      for (const item of files) {
        if (item.path) await fs.promises.unlink(item.path).catch(() => {})
      }
      const err = new Error('One of the uploaded files is not a valid PDF document.')
      err.statusCode = 400
      throw err
    }
  }
}

async function saveDocuments(application_id, files, db = defaultDb, uploadedR2Keys = []) {
  if (!files || files.length === 0) return 0
  const r2Bucket = getWorkerEnv()?.APPLICATIONS_BUCKET || null
  if (isWorkers && !r2Bucket) {
    const err = new Error('Private document storage is currently unavailable. Please try again later.')
    err.statusCode = 503
    throw err
  }
  const saved = []
  for (const f of files) {
    const safeName = sanitizeFilename(f.originalname)
    const bytes = await readUploadedBytes(f)
    if (!bytes) {
      throw new Error('Uploaded file bytes could not be read.')
    }

    let storageBackend = 'local'
    let filePath = f.path || ''
    let fileData = null

    if (r2Bucket) {
      const r2Key = `applications/${application_id}/${crypto.randomUUID()}.pdf`
      await r2Bucket.put(r2Key, bytes, {
        httpMetadata: { contentType: 'application/pdf' },
        customMetadata: { application_id, file_name: safeName },
      })
      uploadedR2Keys.push(r2Key)
      storageBackend = 'r2'
      filePath = r2Key
    } else if (!f.path) {
      storageBackend = 'postgres'
      filePath = `db://${application_id}/${crypto.randomUUID()}.pdf`
      fileData = bytes
    }

    await db.run(
      `INSERT INTO application_documents
        (application_id, file_name, file_path, mime_type, size, storage_backend, file_data)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [application_id, safeName, filePath, 'application/pdf', f.size || bytes.length, storageBackend, fileData],
    )
    saved.push(f)
  }
  return saved.length
}

async function cleanupOrphanedUploads(files, uploadedR2Keys) {
  const r2Bucket = getWorkerEnv()?.APPLICATIONS_BUCKET || null
  if (r2Bucket && uploadedR2Keys.length > 0) {
    await Promise.all(uploadedR2Keys.map((key) => r2Bucket.delete(key).catch(() => {})))
  }
  if (files && files.length > 0) {
    await Promise.all(
      files.filter((f) => f.path).map((f) => fs.promises.unlink(f.path).catch(() => {})),
    )
  }
}

/**
 * Rejects markup and control characters in anonymous user input.
 * @param {string} value
 * @param {number} maxLength
 * @param {boolean} [allowPunctuation] allow , . ; : ' ( ) / & ? ! % # + - _ @ for free-text
 */
function isSafeText(value, maxLength, allowPunctuation = false) {
  const text = String(value ?? '')
  if (!text || text.length > maxLength) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F<>]/.test(text)) return false
  // Forward slash needs no escape inside a character class.
  const punctuated = new RegExp('^[\\p{L}\\p{N}\\p{M} ,.;:\'()/&?!%#+@_-]+$', 'u')
  const simple = /^[\p{L}\p{M} '-.]+$/u
  return (allowPunctuation ? punctuated : simple).test(text)
}

// Public application submission (JSON or multipart with PDFs)
router.post('/', upload.array('documents', 5), async (req, res) => {
  const isEnabled = (getWorkerEnv()?.PUBLIC_APPLICATIONS_ENABLED ?? process.env.PUBLIC_APPLICATIONS_ENABLED) === 'true'
  if (!isEnabled) {
    return res.status(503).json({
      error: 'Online loan applications will open soon. In the meantime, please contact our team via the Contact page or by phone.',
      applications_disabled: true,
    })
  }
  try {
    // Anti-spam honeypot check
    if (req.body?.website && String(req.body.website).trim() !== '') {
      return res.status(400).json({ error: 'Invalid submission.' })
    }

    // Per-IP rate limit
    const ip = clientIp(req)
    if (!allowApplicationSubmission(ip)) {
      return res.status(429).json({
        error: 'Too many applications submitted from your connection. Please wait before trying again.',
      })
    }

    const {
      first,
      last,
      email,
      phone,
      amount,
      loanType,
      loan_product_id,
      loanProductId,
      date,
      monthly,
      message,
      submissionToken,
    } = req.body || {}
    const firstName = String(first ?? '').trim()
    const lastName = String(last ?? '').trim()
    const emailValue = String(email ?? '').trim()
    const phoneValue = String(phone ?? '').trim()
    const messageValue = String(message ?? '').trim()
    const amountValue = Number(amount)
    const duration = Number(monthly)
    const today = new Date().toISOString().slice(0, 10)
    const applicationDate = String(date ?? '').trim() || today

    const rawToken = String(submissionToken || req.headers['x-idempotency-key'] || '').trim()
    const idempotencyKey = /^[a-zA-Z0-9_-]{8,64}$/.test(rawToken) ? rawToken : null

    if (idempotencyKey) {
      const existingByToken = await queryOne(
        'SELECT application_id, status FROM loan_applications WHERE idempotency_key = ?',
        [idempotencyKey],
      )
      if (existingByToken) {
        return res.status(200).json({
          success: true,
          duplicate: true,
          application_id: existingByToken.application_id,
          message: 'Your application has already been received.',
        })
      }
    }

    if (!firstName || !lastName || !emailValue || !phoneValue) {
      return res.status(400).json({ error: 'First name, last name, email address and phone number are required.' })
    }
    // This endpoint is anonymous and its input is later rendered inside the LMS
    // (reports, print views, staff screens). Reject markup and control
    // characters outright rather than trying to encode on the way out.
    if (!isSafeText(firstName, 80) || !isSafeText(lastName, 80)) {
      return res.status(400).json({ error: 'Names may only contain letters, spaces, hyphens and apostrophes.' })
    }
    // eslint-disable-next-line no-control-regex
    if (emailValue.length > 255 || /[\u0000-\u001F\u007F<>]/.test(emailValue) || !EMAIL_RE.test(emailValue)) {
      return res.status(400).json({ error: 'Please enter a valid email address.' })
    }
    if (messageValue && !isSafeText(messageValue, 2000, true)) {
      return res.status(400).json({ error: 'Your message contains unsupported characters.' })
    }
    if (!isValidRwPhone(phoneValue)) {
      return res.status(400).json({ error: 'Please enter a valid 9-digit phone number.' })
    }
    if (!Number.isFinite(amountValue) || amountValue < 1000) {
      return res.status(400).json({ error: 'Loan amount must be at least 1,000 RWF.' })
    }
    if (!loanType && !loan_product_id && !loanProductId) {
      return res.status(400).json({ error: 'Please select a loan product.' })
    }
    if (!Number.isInteger(duration) || duration < 1) {
      return res.status(400).json({ error: 'Invalid repayment period.' })
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(applicationDate) || applicationDate > today) {
      return res.status(400).json({ error: 'Please provide a valid application date.' })
    }

    // Fail safely in Workers if private R2 storage is unavailable
    if (isWorkers && req.files?.length > 0 && !getWorkerEnv()?.APPLICATIONS_BUCKET) {
      return res.status(503).json({
        error: 'Document storage is temporarily unavailable. Please try again later.',
      })
    }

    // Validate uploaded PDF bytes and total size before inserting the application
    await validateUploadedFiles(req.files)

    const normalizedPhone = rwPhoneFull(phoneValue)
    // Public applicants must not modify or automatically associate with existing
    // customer records. All unverified identity matches must be reviewed by
    // authorized staff during loan application review in the admin dashboard.
    const applicantName = `${firstName} ${lastName}`.trim()
    const chosenProductId = loan_product_id || loanProductId
    const product = await resolveProduct({
      loanProductId: chosenProductId,
      loanType,
      amount: amountValue,
    })
    if (!product) {
      return res.status(400).json({
        error: 'The selected loan product is not available. Please select an active loan product.',
        invalid_product: true,
      })
    }

    const minAmount = Number(product.min_amount) || 0
    const maxAmount = Number(product.max_amount) || 0
    if (minAmount > 0 && amountValue < minAmount) {
      return res.status(400).json({
        error: `The loan amount must be at least ${minAmount.toLocaleString()} RWF for ${product.name}.`,
      })
    }
    if (maxAmount > 0 && amountValue > maxAmount) {
      return res.status(400).json({
        error: `The loan amount cannot exceed ${maxAmount.toLocaleString()} RWF for ${product.name}.`,
      })
    }

    const minDuration = Number(product.min_duration) || 1
    const maxDuration = Number(product.max_duration) || 6
    if (minDuration > 0 && duration < minDuration) {
      return res.status(400).json({
        error: `The repayment period must be at least ${minDuration} month(s) for ${product.name}.`,
      })
    }
    if (maxDuration > 0 && duration > maxDuration) {
      return res.status(400).json({
        error: `The repayment period cannot be more than ${maxDuration} months for ${product.name}.`,
      })
    }

    // Prevent accidental double-submissions within 2 minutes for identical details
    const twoMinutesAgo = new Date(Date.now() - 2 * 60 * 1000)
    const recentDuplicate = await queryOne(
      `SELECT application_id FROM loan_applications
       WHERE applicant_phone = ? AND loan_product_id = ? AND requested_amount = ? AND created_at > ?
       ORDER BY id DESC LIMIT 1`,
      [normalizedPhone, product.id, amountValue, twoMinutesAgo],
    )
    if (recentDuplicate) {
      return res.status(409).json({
        error: `A matching application (${recentDuplicate.application_id}) was just submitted. Please wait a moment before submitting again.`,
        application_id: recentDuplicate.application_id,
      })
    }

    let application_id = ''
    let docCount = 0
    for (let attempt = 0; attempt < 5; attempt++) {
      const uploadedR2Keys = []
      try {
        const result = await withTransaction(async (tx) => {
          const maxApp = await tx.queryOne(
            `SELECT COALESCE(MAX(CAST(SUBSTRING(application_id, 5) AS UNSIGNED)), 0) AS n
             FROM loan_applications`,
          )
          const candidateId = genId('APP', Number(maxApp.n))
          await tx.run(
            `INSERT INTO loan_applications
              (application_id, customer_id, loan_product_id, requested_amount, duration, purpose,
               application_date, status, applicant_first_name, applicant_last_name,
               applicant_email, applicant_phone, idempotency_key)
             VALUES (?, ?, ?, ?, ?, ?, ?, 'pending', ?, ?, ?, ?, ?)`,
            [
              candidateId,
              null, // Unverified identity matches must be reviewed by authorized staff
              product.id,
              amountValue,
              duration,
              messageValue || null,
              applicationDate,
              firstName,
              lastName,
              emailValue || null,
              normalizedPhone,
              idempotencyKey,
            ],
          )
          const savedDocs = await saveDocuments(candidateId, req.files, tx, uploadedR2Keys)
          return { application_id: candidateId, docCount: savedDocs }
        })
        application_id = result.application_id
        docCount = result.docCount
        break
      } catch (error) {
        await cleanupOrphanedUploads(
          error?.code === '23505' && attempt < 4 ? [] : req.files,
          uploadedR2Keys,
        )
        if (error?.code === '23505' && idempotencyKey) {
          const dup = await queryOne(
            'SELECT application_id FROM loan_applications WHERE idempotency_key = ?',
            [idempotencyKey],
          )
          if (dup) {
            await cleanupOrphanedUploads(req.files, [])
            return res.status(200).json({
              success: true,
              duplicate: true,
              application_id: dup.application_id,
              message: 'Your application has already been received.',
            })
          }
        }
        if (error?.code !== '23505' || attempt === 4) throw error
      }
    }
    if (!application_id) {
      await cleanupOrphanedUploads(req.files, [])
      return res.status(500).json({ error: 'Could not allocate an application reference. Please try again.' })
    }

    await writeAudit({
      action: 'APPLICATION_CREATED',
      description: `Website application ${application_id} for ${applicantName}${docCount ? ` with ${docCount} document(s)` : ''}`,
      relatedRecord: `application:${application_id}`,
    })

    // Non-blocking customer & staff notifications (never fail or duplicate an already-saved application)
    try {
      await sendApplicationConfirmationEmail({
        toEmail: emailValue,
        applicantName,
        applicationId: application_id,
        productName: product.name,
        applicationDate,
      })

      const staffRows = await queryAll(
        `SELECT email FROM users
         WHERE role IN ('super_admin', 'manager', 'loan_officer')
           AND status = 'active'
           AND email IS NOT NULL`,
      )
      const staffEmails = staffRows.map((r) => r.email).filter(Boolean)
      const fallbackEmail = getWorkerEnv()?.EMAIL_REPLY_TO || process.env.EMAIL_REPLY_TO || 'adele1company@gmail.com'
      const notifyList = staffEmails.length > 0 ? staffEmails : [fallbackEmail]
      await sendStaffNewApplicationEmail({
        toEmails: notifyList,
        applicationId: application_id,
        productName: product.name,
        applicationDate,
        documentCount: docCount,
      })
    } catch {
      // Email failure must never affect the saved application
    }

    res.status(201).json({
      success: true,
      application_id,
      document_count: docCount,
      message: 'Your application has been received. We will contact you within one business day.',
    })
  } catch (e) {
    handleError(res, e)
  }
})

// Applicant identity documents contain national IDs and income evidence. Only
// staff who already handle loan applications may list or download them;
// finance staff have no business seeing this PII.
const DOCUMENT_ROLES = ['super_admin', 'manager', 'loan_officer']

// List documents for an application (staff only)
router.get('/documents', requireAuth, requireRole(...DOCUMENT_ROLES), async (req, res) => {
  try {
    const application_id = req.query.application_id
    if (!application_id)
      return res.status(400).json({ error: 'application_id is required.' })

    const rows = await queryAll(
      `SELECT id, application_id, file_name, file_path, mime_type, size, storage_backend, uploaded_at
       FROM application_documents
       WHERE application_id = ?
       ORDER BY uploaded_at DESC`,
      [application_id],
    )
    res.json({ documents: rows })
  } catch (e) {
    handleError(res, e)
  }
})

// Download a document (staff only)
router.get('/documents/:id/file', requireAuth, requireRole(...DOCUMENT_ROLES), async (req, res) => {
  try {
    const doc = await queryOne(
      'SELECT * FROM application_documents WHERE id = ?',
      [req.params.id],
    )
    if (!doc) return res.status(404).json({ error: 'Document not found.' })

    res.setHeader('Content-Type', 'application/pdf')
    res.setHeader('X-Content-Type-Options', 'nosniff')
    res.setHeader('Content-Security-Policy', "default-src 'none'; sandbox")
    res.setHeader('Content-Disposition', `attachment; filename="${encodeURIComponent(doc.file_name)}"`)

    if (doc.storage_backend === 'r2') {
      const r2Bucket = getWorkerEnv()?.APPLICATIONS_BUCKET || null
      if (!r2Bucket) {
        return res.status(503).json({ error: 'Document storage bucket is not configured.' })
      }
      const obj = await r2Bucket.get(doc.file_path)
      if (!obj) return res.status(404).json({ error: 'Document not found in storage.' })
      const ab = await obj.arrayBuffer()
      return res.send(Buffer.from(ab))
    }

    if (doc.storage_backend === 'postgres' || doc.file_data) {
      if (!doc.file_data) {
        return res.status(404).json({ error: 'Document content is missing.' })
      }
      return res.send(Buffer.isBuffer(doc.file_data) ? doc.file_data : Buffer.from(doc.file_data))
    }

    // Local filesystem fallback (Node.js development)
    const resolved = path.resolve(doc.file_path)
    if (!resolved.startsWith(path.resolve(UPLOAD_DIR) + path.sep)) {
      return res.status(400).json({ error: 'Invalid document path.' })
    }

    if (!fs.existsSync(resolved)) {
      return res.status(404).json({ error: 'File is missing on the server.' })
    }

    fs.createReadStream(resolved).pipe(res)
  } catch (e) {
    handleError(res, e)
  }
})

export default router