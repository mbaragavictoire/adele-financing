/**
 * Cloudflare Worker Entry Point for ADELE Financing (adelefinancing.com)
 *
 * Dedicated API Worker:
 * - Scoped exclusively to /api/* and /health
 * - All other traffic falls through to Cloudflare Pages (adele-financing)
 *
 * Reuses the existing ADELE Cloudflare Hyperdrive connection:
 * - Hyperdrive Name: adele-supabase-test
 * - Hyperdrive ID: 9cd33dc5a7ef42b58379d8cceabe24ca
 * - Cloudflare Account: ac331cde6d2143202bd5d996eb483486
 * - Upstream: aws-0-eu-west-1.pooler.supabase.com:5432 (Session pooler, adele_railway, verify-full TLS)
 * - Schema: adele_private
 *
 * Connects via cross-Worker RPC to PASSWORD_CPU Durable Object in adele-workers-preparation
 * for CPU-safe legacy bcrypt verification.
 */

import { configureDatabase, pingDatabase } from '../server/db.js'
import { configureCrypto } from '../server/crypto.js'
import { configureWorkerEnv } from '../server/financialGuard.js'
import { app } from '../server/index.js'
import { httpServerHandler } from 'cloudflare:node'

// Listen on an internal virtual port mapped to Cloudflare's HTTP server handler
const PORT = 4000
app.listen(PORT)

const nodeHandler = httpServerHandler({ port: PORT })

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)

    // Reusing the verified ADELE Cloudflare Hyperdrive connection (adele-supabase-test)
    const dbUrl = env.HYPERDRIVE?.connectionString || env.DATABASE_URL || env.SUPABASE_DB_URL
    if (dbUrl) {
      configureDatabase({
        connectionString: dbUrl,
        perRequest: true,
        // Hyperdrive manages the upstream verify-full TLS directly
        ssl: env.HYPERDRIVE ? undefined : { rejectUnauthorized: true },
        schema: env.DB_SCHEMA || 'adele_private',
      })
    }

    // Configure Worker environment bindings directly from env
    configureWorkerEnv(env)

    // Configure cross-Worker Durable Object RPC for CPU-safe bcrypt verification
    configureCrypto({
      passwordCpu: env.PASSWORD_CPU,
      isWorkers: true,
    })

    if (env.RESEND_API_KEY) {
      process.env.RESEND_API_KEY = env.RESEND_API_KEY
    }
    if (env.EMAIL_FROM) {
      process.env.EMAIL_FROM = env.EMAIL_FROM
    }
    if (env.EMAIL_REPLY_TO) {
      process.env.EMAIL_REPLY_TO = env.EMAIL_REPLY_TO
    }

    // 1. Health check route: minimal public information without leaking internal infrastructure details
    if (url.pathname === '/health' || url.pathname === '/api/health') {
      let liveConnected = false

      if (dbUrl) {
        try {
          // Real read-only database query probe (SELECT 1 AS ok)
          liveConnected = await pingDatabase()
        } catch {
          liveConnected = false
        }
      }

      const status = liveConnected ? 'healthy' : 'unhealthy'
      const httpCode = liveConnected ? 200 : 503

      return new Response(
        JSON.stringify({
          status,
          service: 'adele-financing-api',
          database: liveConnected ? 'connected' : 'unavailable',
        }),
        {
          status: httpCode,
          headers: {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0',
          },
        }
      )
    }

    // 2. API routes go to Express
    if (url.pathname.startsWith('/api')) {
      return nodeHandler.fetch(request, env, ctx)
    }

    // 3. Fallback for static assets if bound, else pass through to Express
    if (env.ASSETS) {
      return env.ASSETS.fetch(request)
    }

    return nodeHandler.fetch(request, env, ctx)
  },
}
