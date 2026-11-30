/**
 * PostgreSQL (Supabase) data access for the ADELE Loan Management System.
 *
 * The route handlers were written against MySQL with `?` placeholders,
 * `@name` placeholders and a { lastInsertRowid, changes } result shape. This
 * module keeps exactly that interface so the business code did not have to be
 * rewritten, and translates each statement to PostgreSQL at the boundary:
 *
 *   - `?` and `@name` become `$1..$n` (string literals are left untouched)
 *   - MySQL backtick identifiers become double-quoted identifiers
 *   - LIKE becomes ILIKE, preserving MySQL's case-insensitive matching
 *   - CURDATE(), CAST(.. AS UNSIGNED) and DATE_FORMAT(.., '%Y-%m') are mapped
 *   - INSERT statements get `RETURNING id` so lastInsertRowid still works
 *
 * Two connection modes exist:
 *
 *   - Node (local development, scripts): one shared pg.Pool.
 *   - Cloudflare Workers: a Worker may not reuse an I/O object across requests,
 *     so every request lazily opens its own client (through Hyperdrive, which
 *     does the real pooling) and closes it when the response is finished.
 *
 * The schema is NOT created at start-up any more. It lives in versioned SQL
 * under supabase/migrations and is applied deliberately (scripts/db-migrate.mjs).
 */
import pg from 'pg'
import { AsyncLocalStorage } from 'node:async_hooks'

// --- Result typing ---------------------------------------------------------
// Keep values shaped the way the MySQL driver (dateStrings: true) returned
// them, because the routes and the React pages depend on those shapes.
pg.types.setTypeParser(20, (v) => (v === null ? null : Number(v))) // int8: COUNT(*), SUM(int)
pg.types.setTypeParser(1700, (v) => (v === null ? null : Number(v))) // numeric: money
pg.types.setTypeParser(1082, (v) => v) // date: keep 'YYYY-MM-DD'
pg.types.setTypeParser(1184, (v) => (v === null ? null : new Date(v).toISOString())) // timestamptz
pg.types.setTypeParser(1114, (v) => (v === null ? null : new Date(`${v.replace(' ', 'T')}Z`).toISOString()))

// --- Configuration ---------------------------------------------------------
const config = {
  connectionString: null,
  perRequest: false,
  ssl: undefined,
  schema: null,
}

export const KNOWN_TABLES = [
  'roles',
  'users',
  'customers',
  'loan_products',
  'loan_applications',
  'loans',
  'repayment_schedules',
  'repayments',
  'payments',
  'audit_logs',
  'settings',
  'revoked_tokens',
  'sessions',
  'login_attempts',
  'incomes',
  'expenses',
  'application_documents',
  'contact_messages',
  'contact_message_replies',
]

export function resolvedSchema() {
  if (config.schema) return config.schema
  if (process.env.DB_SCHEMA) return process.env.DB_SCHEMA
  return null
}

/**
 * Called by the runtime entry point (server/index.js for Node, worker/index.js
 * for Cloudflare) before the first request.
 */
export function configureDatabase({ connectionString, perRequest = false, ssl, schema } = {}) {
  config.connectionString = connectionString || null
  config.perRequest = Boolean(perRequest)
  config.ssl = ssl
  if (schema !== undefined) {
    config.schema = schema || null
  }
}

function resolvedConnectionString() {
  const value = config.connectionString || process.env.DATABASE_URL
  if (!value) {
    const error = new Error('Database is not configured (DATABASE_URL / Hyperdrive binding missing).')
    error.code = 'DB_NOT_CONFIGURED'
    throw error
  }
  return value
}

export function isDatabaseConfigured() {
  return Boolean(config.connectionString || process.env.DATABASE_URL)
}

let pool = null
function getPool() {
  if (!pool) {
    pool = new pg.Pool({
      connectionString: resolvedConnectionString(),
      ssl: config.ssl,
      max: Number(process.env.DB_POOL_MAX || 5),
      idleTimeoutMillis: 30000,
      connectionTimeoutMillis: 15000,
    })
    pool.on('connect', (client) => {
      const schema = resolvedSchema()
      const searchPathSql = schema ? `SET search_path TO "${schema}", public` : 'SET search_path TO public'
      client.query(searchPathSql).catch((e) => {
        console.error('Failed to set search_path on pool client:', e.message)
      })
    })
    pool.on('error', (e) => console.error('PostgreSQL pool error:', e.message))
  }
  return pool
}

// --- Per-request clients (Cloudflare Workers) ------------------------------
const requestScope = new AsyncLocalStorage()

async function scopedClient(scope) {
  if (scope.client && !scope.closed) return scope.client
  if (scope.closed) {
    const client = new pg.Client({ connectionString: resolvedConnectionString(), ssl: config.ssl })
    await client.connect()
    const schema = resolvedSchema()
    if (schema) {
      await client.query(`SET search_path TO "${schema}", public`).catch(() => {})
    }
    return {
      query: async (...args) => {
        try {
          return await client.query(...args)
        } finally {
          client.end().catch(() => {})
        }
      },
    }
  }
  if (!scope.connecting) {
    scope.connecting = (async () => {
      const client = new pg.Client({ connectionString: resolvedConnectionString(), ssl: config.ssl })
      client.on('error', (e) => {
        if (!scope.closed) {
          console.error('PostgreSQL client error:', e.message)
        }
      })
      await client.connect()
      const schema = resolvedSchema()
      if (schema) {
        await client.query(`SET search_path TO "${schema}", public`).catch((e) => {
          console.error('Failed to set search_path on scoped client:', e.message)
        })
      }
      scope.client = client
      return client
    })()
  }
  return scope.connecting
}

/**
 * Express middleware. In per-request mode it opens a lazy database scope for
 * the request and closes the connection once the response has been sent. In
 * pool mode it does nothing.
 */
export function requestDbScope(req, res, next) {
  if (!config.perRequest) return next()
  const scope = { client: null, connecting: null, closed: false }
  const close = () => {
    if (scope.closed) return
    scope.closed = true
    const pending = scope.connecting
    if (pending) {
      pending.then((c) => c.end()).catch(() => {})
    }
  }
  res.once('finish', close)
  res.once('close', close)
  requestScope.run(scope, next)
}

/** Object with pg's `query` method: the request's client, or the pool. */
async function executor() {
  if (config.perRequest) {
    const scope = requestScope.getStore()
    if (scope) return scopedClient(scope)
    // Outside a request (should not happen in Workers): a throwaway client.
    const client = new pg.Client({ connectionString: resolvedConnectionString(), ssl: config.ssl })
    await client.connect()
    const schema = resolvedSchema()
    if (schema) {
      await client.query(`SET search_path TO "${schema}", public`).catch(() => {})
    }
    return {
      query: async (...args) => {
        try {
          return await client.query(...args)
        } finally {
          client.end().catch(() => {})
        }
      },
    }
  }
  return getPool()
}

// --- MySQL-flavoured SQL -> PostgreSQL ------------------------------------
const TRANSLATED = new Map()

/**
 * Rewrites one statement. Single-quoted literals are copied verbatim, so a
 * question mark or an @ inside a string is never mistaken for a placeholder.
 */
export function translateSql(sql, named) {
  const schema = resolvedSchema()
  const cacheKey = `${schema || ''}:${named ? 'n' : 'p'}:${sql}`
  const cached = TRANSLATED.get(cacheKey)
  if (cached) return cached

  let source = String(sql)
    .replace(/DATE_FORMAT\(\s*([^,()]+?)\s*,\s*'%Y-%m'\s*\)/gi, "to_char($1, 'YYYY-MM')")
    .replace(/CURDATE\(\s*\)/gi, 'CURRENT_DATE')
    .replace(/AS\s+UNSIGNED\b/gi, 'AS BIGINT')
    .replace(/ON\s+DUPLICATE\s+KEY\s+UPDATE\s+value\s*=\s*VALUES\s*\(\s*value\s*\)/gi, 'ON CONFLICT ("key") DO UPDATE SET value = EXCLUDED.value')
    .replace(/ON\s+DUPLICATE\s+KEY\s+UPDATE\s+[`"]?key[`"]?\s*=\s*[`"]?key[`"]?/gi, 'ON CONFLICT ("key") DO NOTHING')
    .replace(/\bsuccessful\s*=\s*0\b/gi, 'successful = FALSE')
    .replace(/\bsuccessful\s*=\s*1\b/gi, 'successful = TRUE')

  let out = ''
  let index = 0
  const names = []
  const nameIndex = new Map()
  let i = 0
  while (i < source.length) {
    const ch = source[i]
    if (ch === "'") {
      // Copy a whole literal, honouring '' escapes.
      let j = i + 1
      while (j < source.length) {
        if (source[j] === "'" && source[j + 1] === "'") j += 2
        else if (source[j] === "'") break
        else j += 1
      }
      out += source.slice(i, j + 1)
      i = j + 1
      continue
    }
    if (ch === '`') {
      out += '"'
      i += 1
      continue
    }
    if (!named && ch === '?') {
      index += 1
      out += `$${index}`
      i += 1
      continue
    }
    if (named && ch === '@' && /\w/.test(source[i + 1] || '')) {
      let j = i + 1
      while (j < source.length && /\w/.test(source[j])) j += 1
      const name = source.slice(i + 1, j)
      if (!nameIndex.has(name)) {
        names.push(name)
        nameIndex.set(name, names.length)
      }
      out += `$${nameIndex.get(name)}`
      i = j
      continue
    }
    // Case-insensitive LIKE, as MySQL's utf8mb4_unicode_ci behaved.
    if ((ch === 'L' || ch === 'l') && /^like\b/i.test(source.slice(i, i + 5)) && !/[\w]/.test(source[i - 1] || ' ')) {
      out += 'ILIKE'
      i += 4
      continue
    }
    out += ch
    i += 1
  }

  if (schema) {
    const tablePattern = new RegExp(
      `\\b(FROM|JOIN|INTO|UPDATE|TABLE)\\s+(?!["\`]?${schema}["\`]?\\.)["\`]?(${KNOWN_TABLES.join('|')})["\`]?\\b`,
      'gi',
    )
    out = out.replace(tablePattern, `$1 "${schema}"."$2"`)
  }

  const needsReturningId = /^\s*INSERT\s+INTO\s+(?:["`]?\w+["`]?\.)?["`]?(users|customers|loan_products|loan_applications|loans|repayments|payments|incomes|expenses|contact_messages|contact_message_replies)["`]?\b/i.test(out)
  if (needsReturningId && !/\bRETURNING\b/i.test(out) && !/\bON\s+CONFLICT\b/i.test(out)) {
    out = `${out.replace(/;\s*$/, '')} RETURNING id`
  }

  const result = { text: out, names }
  if (TRANSLATED.size < 2000) TRANSLATED.set(cacheKey, result)
  return result
}

function toArgs(sql, params) {
  if (params == null) {
    return { text: translateSql(sql, false).text, values: [] }
  }
  if (Array.isArray(params)) {
    return { text: translateSql(sql, false).text, values: params.map(normalizeValue) }
  }
  const { text, names } = translateSql(sql, true)
  return { text, values: names.map((k) => normalizeValue(params[k])) }
}

function normalizeValue(value) {
  if (value === undefined) return null
  return value
}

async function queryAllWith(exec, sql, params) {
  const { text, values } = toArgs(sql, params)
  const result = await exec.query(text, values)
  return result.rows
}

async function queryOneWith(exec, sql, params) {
  const rows = await queryAllWith(exec, sql, params)
  return rows[0]
}

async function runWith(exec, sql, params) {
  const { text, values } = toArgs(sql, params)
  const result = await exec.query(text, values)
  const first = result.rows?.[0]
  return {
    lastInsertRowid: first && first.id !== undefined ? first.id : undefined,
    changes: result.rowCount ?? 0,
  }
}

export async function queryAll(sql, params) {
  return queryAllWith(await executor(), sql, params)
}

export async function queryOne(sql, params) {
  return queryOneWith(await executor(), sql, params)
}

export async function run(sql, params) {
  return runWith(await executor(), sql, params)
}

/**
 * Runs the callback inside one database transaction on one connection. The
 * callback receives { queryAll, queryOne, run } bound to that connection.
 */
export async function withTransaction(callback) {
  let client
  let release
  if (config.perRequest) {
    // The request owns exactly one connection; use it for the transaction.
    client = await executor()
    release = () => {}
  } else {
    client = await getPool().connect()
    release = () => client.release()
  }
  try {
    await client.query('BEGIN')
    const tx = {
      queryAll: (sql, params) => queryAllWith(client, sql, params),
      queryOne: (sql, params) => queryOneWith(client, sql, params),
      run: (sql, params) => runWith(client, sql, params),
    }
    const result = await callback(tx)
    await client.query('COMMIT')
    return result
  } catch (error) {
    try {
      await client.query('ROLLBACK')
    } catch {
      // Preserve the original database error.
    }
    throw error
  } finally {
    release()
  }
}

/** Lightweight connectivity probe used by /api/health. */
export async function pingDatabase() {
  const row = await queryOne('SELECT 1 AS ok')
  return Number(row?.ok) === 1
}

/** Closes the Node pool (scripts call this so the process can exit). */
export async function closeDatabase() {
  if (pool) {
    const p = pool
    pool = null
    await p.end()
  }
}
