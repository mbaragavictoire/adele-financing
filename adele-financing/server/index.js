import './env.js'
import express from 'express'
import cors from 'cors'
import multer from 'multer'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { isDatabaseConfigured, pingDatabase, requestDbScope } from './db.js'
import { securityHeaders } from './security.js'
import { maybePruneLoginAttempts } from './rateLimit.js'
import { pruneSessions } from './session.js'

function getSafeDirname() {
  if (typeof import.meta !== 'undefined' && typeof import.meta.url === 'string' && import.meta.url.startsWith('file:')) {
    try {
      return path.dirname(fileURLToPath(import.meta.url))
    } catch {
      /* ignore */
    }
  }
  if (typeof process !== 'undefined' && typeof process.cwd === 'function') {
    return process.cwd()
  }
  return '/'
}

const __dirname = getSafeDirname()

const boot = { ready: true, waiters: [] }

function markBootReady() {
  boot.ready = true
  for (const release of boot.waiters.splice(0)) release(true)
}

function awaitBoot(timeoutMs) {
  if (boot.ready) return Promise.resolve(true)
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve('timeout'), timeoutMs)
    boot.waiters.push(() => {
      clearTimeout(timer)
      resolve(true)
    })
  })
}

export const app = express()
const PORT = process.env.PORT || 4000

app.set('trust proxy', Number(process.env.TRUST_PROXY_HOPS || 1))
app.use(securityHeaders)

const ALLOWED_ORIGINS = String(process.env.CORS_ORIGINS || '')
  .split(',')
  .map((o) => o.trim())
  .filter(Boolean)

const CONFIGURED_HOSTS = new Set(
  ALLOWED_ORIGINS.flatMap((origin) => {
    try {
      return [new URL(origin).host.toLowerCase()]
    } catch {
      return []
    }
  }),
)

app.use(
  cors({
    origin(origin, callback) {
      if (!origin) return callback(null, true)
      if (ALLOWED_ORIGINS.length === 0) return callback(null, true)
      callback(null, ALLOWED_ORIGINS.includes(origin))
    },
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type'],
    maxAge: 600,
  }),
)

// CSRF backstop
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS'])
app.use('/api', (req, res, next) => {
  if (SAFE_METHODS.has(req.method)) return next()

  const origin = req.headers.origin
  if (!origin) return next()

  let originHost
  try {
    originHost = new URL(origin).host.toLowerCase()
  } catch {
    return res.status(403).json({ error: 'Request origin could not be verified.' })
  }

  const requestHost = String(req.headers.host || '').toLowerCase()
  if (originHost !== requestHost && !CONFIGURED_HOSTS.has(originHost)) {
    return res.status(403).json({ error: 'Cross-site request refused.' })
  }
  next()
})

app.use(express.json({ limit: '256kb' }))

// Attach per-request database scoping (essential for serverless / edge runtimes)
app.use(requestDbScope)

app.get('/api/health', async (req, res) => {
  let dbOk = false
  if (isDatabaseConfigured()) {
    try {
      dbOk = await pingDatabase()
    } catch {
      /* ignore */
    }
  }
  res.status(200).json({
    status: 'ok',
    service: 'adele-lms-api',
    database: isDatabaseConfigured() ? (dbOk ? 'connected' : 'error') : 'not_configured',
  })
})

const BOOT_WAIT_MS = 30000
app.use('/api', (req, res, next) => {
  if (req.path === '/health') return next()

  awaitBoot(BOOT_WAIT_MS).then((ready) => {
    if (ready === true) return next()
    res.setHeader('Retry-After', '5')
    res.status(503).json({ error: 'The system is still starting up. Please retry.' })
  })
})

import authRouter from './routes/auth.js'
import customersRouter from './routes/customers.js'
import loanProductsRouter from './routes/loanProducts.js'
import applicationsRouter from './routes/loanApplications.js'
import loansRouter from './routes/loans.js'
import repaymentsRouter from './routes/repayments.js'
import paymentsRouter from './routes/payments.js'
import reportsRouter from './routes/reports.js'
import usersRouter from './routes/users.js'
import settingsRouter from './routes/settings.js'
import auditLogsRouter from './routes/auditLogs.js'
import sessionsRouter from './routes/sessions.js'
import dashboardRouter from './routes/dashboard.js'
import financeRouter from './routes/finance.js'
import publicApplicationsRouter from './routes/publicApplications.js'
import contactRouter from './routes/contactMessages.js'

app.use('/api/auth', authRouter)
app.use('/api/customers', customersRouter)
app.use('/api/loan-products', loanProductsRouter)
app.use('/api/loan-applications', applicationsRouter)
app.use('/api/loans', loansRouter)
app.use('/api/repayments', repaymentsRouter)
app.use('/api/payments', paymentsRouter)
app.use('/api/reports', reportsRouter)
app.use('/api/users', usersRouter)
app.use('/api/settings', settingsRouter)
app.use('/api/audit-logs', auditLogsRouter)
app.use('/api/sessions', sessionsRouter)
app.use('/api/dashboard', dashboardRouter)
app.use('/api/finance', financeRouter)
app.use('/api/apply', publicApplicationsRouter)
app.use('/api/contact', contactRouter)

// Serve built frontend in production (Node.js runtime only; Cloudflare Workers uses Pages/Assets)
const isWorkersRuntime = typeof navigator !== 'undefined' && navigator.userAgent === 'Cloudflare-Workers'
if (!isWorkersRuntime) {
  const distDir = path.join(__dirname, '..', 'dist')
  app.use(express.static(distDir))
  app.get(/^(?!\/api).*/, (req, res) => {
    res.sendFile(path.join(distDir, 'index.html'))
  })
}

// Central error handler
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err)

  if (err instanceof multer.MulterError) {
    const message =
      err.code === 'LIMIT_FILE_SIZE'
        ? 'Each document must be 10 MB or smaller.'
        : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE'
          ? 'Too many files were uploaded. A maximum of 5 PDF documents is allowed.'
          : 'The upload could not be processed.'
    return res.status(400).json({ error: message })
  }

  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: 'Malformed JSON body.' })
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: 'Request body is too large.' })
  }

  const status = Number(err?.status || err?.statusCode)
  if (Number.isInteger(status) && status >= 400 && status < 500) {
    return res.status(status).json({ error: err.message || 'Request could not be completed.' })
  }

  if (typeof err?.message === 'string' && /allowed|not a valid PDF/i.test(err.message)) {
    return res.status(400).json({ error: err.message })
  }

  console.error('Unhandled error:', err)
  res.status(500).json({ error: 'An unexpected error occurred.' })
})

app.use((req, res) => {
  res.status(404).json({ error: 'Route not found.' })
})

// Start server if run directly in Node (never in Cloudflare Workers)
if (!isWorkersRuntime && process.env.NODE_ENV !== 'test' && !process.env.CF_PAGES && !process.env.WORKER) {
  app.listen(PORT, async () => {
    console.log(`ADELE LMS API listening on http://localhost:${PORT}`)
    if (isDatabaseConfigured()) {
      try {
        const ok = await pingDatabase()
        if (ok) console.log('Database connected successfully (PostgreSQL).')
      } catch (e) {
        console.warn('Initial database ping failed:', e.message)
      }
    }
  })

  // Housekeeping timers only in persistent Node processes
  try {
    maybePruneLoginAttempts()
    const t1 = setInterval(maybePruneLoginAttempts, 60 * 60 * 1000)
    if (t1.unref) t1.unref()

    pruneSessions().catch(() => {})
    const t2 = setInterval(() => pruneSessions().catch(() => {}), 60 * 60 * 1000)
    if (t2.unref) t2.unref()
  } catch {
    /* ignore */
  }
}

export { awaitBoot, markBootReady }
export default app
