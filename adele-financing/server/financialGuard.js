/**
 * Financial Operations Guard.
 *
 * Enforces the strict policy:
 * "Financial operations remain disabled until separately approved"
 *
 * When disabled, any financial mutation (disbursements, repayments,
 * manual payments, recording income or recording expenses) is blocked
 * server-side with HTTP 403.
 *
 * Reads directly from Cloudflare Worker env bindings when available,
 * falling back to process.env and database settings.
 */

import { queryOne } from './db.js'

let workerEnv = null

export function configureWorkerEnv(env) {
  workerEnv = env || null
}

export function getWorkerEnv() {
  return workerEnv
}

export async function isFinancialOperationsEnabled() {
  const flag = workerEnv?.FINANCIAL_OPERATIONS_ENABLED ?? process.env.FINANCIAL_OPERATIONS_ENABLED
  if (flag === 'true') {
    return true
  }
  try {
    const row = await queryOne('SELECT value FROM settings WHERE "key" = ?', ['financial_operations_enabled'])
    return row?.value === 'true'
  } catch {
    return false
  }
}

export async function requireFinancialOperationsEnabled(req, res, next) {
  const enabled = await isFinancialOperationsEnabled()
  if (!enabled) {
    return res.status(403).json({
      error: 'Financial operations are currently disabled until separately approved by the Super Administrator.',
      financial_operations_disabled: true,
    })
  }
  next()
}
