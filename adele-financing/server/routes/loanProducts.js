import { Router } from 'express'
import { queryAll, queryOne, run } from '../db.js'
import { requireAuth, requireRole, handleError } from '../auth.js'
import { writeAudit } from '../utils.js'

const router = Router()

function mapProduct(row) {
  if (!row) return null
  return {
    id: row.id,
    name: row.name,
    description: row.description || '',
    min_amount: Number(row.min_amount) || 0,
    max_amount: Number(row.max_amount) || 0,
    interest_rate: Number(row.interest_rate) || 0,
    min_duration: Number(row.min_duration) || 1,
    max_duration: Number(row.max_duration) || 6,
    repayment_frequency: row.repayment_frequency || 'Monthly',
    status: row.status || 'active',
    eligibility: row.eligibility || '',
    required_documents: row.required_documents || '',
    created_at: row.created_at,
  }
}

/**
 * Public read-only endpoint returning active loan products.
 * Available to anonymous visitors without authentication.
 */
router.get('/public', async (req, res) => {
  try {
    const rows = await queryAll(
      "SELECT * FROM loan_products WHERE status = 'active' ORDER BY id ASC",
    )
    res.json({ loanProducts: rows.map(mapProduct) })
  } catch (e) {
    handleError(res, e)
  }
})

/**
 * List loan products.
 * Authenticated staff can filter by status/search across all products.
 * Unauthenticated requests safely return active products for public consumption.
 */
router.get('/', async (req, res) => {
  try {
    let sql = 'SELECT * FROM loan_products'
    const params = {}
    const where = []

    // If no user is authenticated, enforce active status for public access
    if (!req.user) {
      where.push("status = 'active'")
    } else {
      if (req.query.status && req.query.status !== '') {
        where.push('status = @status')
        params.status = req.query.status
      }
      if (req.query.search && req.query.search.trim() !== '') {
        where.push('name LIKE @search')
        params.search = `%${req.query.search.trim()}%`
      }
    }

    if (where.length) sql += ` WHERE ${where.join(' AND ')}`
    sql += ' ORDER BY id ASC'

    const rows = await queryAll(sql, params)
    res.json({ loanProducts: rows.map(mapProduct) })
  } catch (e) {
    handleError(res, e)
  }
})

router.get('/:id', async (req, res) => {
  try {
    const row = await queryOne('SELECT * FROM loan_products WHERE id = ?', [req.params.id])
    if (!row) return res.status(404).json({ error: 'Loan product not found.' })
    // Inactive products require staff authentication
    if (row.status !== 'active' && !req.user) {
      return res.status(401).json({ error: 'Authentication required.' })
    }
    res.json({ loanProduct: mapProduct(row) })
  } catch (e) {
    handleError(res, e)
  }
})

router.post('/', requireAuth, requireRole('super_admin', 'manager'), async (req, res) => {
  try {
    const {
      name,
      description,
      min_amount = 0,
      max_amount = 0,
      interest_rate = 0,
      min_duration = 1,
      max_duration = 6,
      repayment_frequency = 'Monthly',
      status = 'active',
      eligibility,
      required_documents,
    } = req.body || {}

    const nameTrimmed = String(name || '').trim()
    if (!nameTrimmed) return res.status(400).json({ error: 'Loan product name is required.' })

    const minAmount = Math.max(0, Number(min_amount) || 0)
    const maxAmount = Math.max(0, Number(max_amount) || 0)
    if (maxAmount > 0 && maxAmount < minAmount) {
      return res.status(400).json({ error: 'Maximum loan amount cannot be less than minimum amount.' })
    }

    const interestRate = Math.max(0, Number(interest_rate) || 0)
    const minDur = Math.max(1, Math.trunc(Number(min_duration) || 1))
    const maxDur = Math.max(minDur, Math.trunc(Number(max_duration) || 6))
    const freq = ['Monthly', 'Weekly', 'Bi-Weekly'].includes(repayment_frequency)
      ? repayment_frequency
      : 'Monthly'
    const statusVal = status === 'inactive' ? 'inactive' : 'active'

    let info
    try {
      info = await run(
        `INSERT INTO loan_products
          (name, description, min_amount, max_amount, interest_rate, min_duration, max_duration, repayment_frequency, status, eligibility, required_documents)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          nameTrimmed,
          description?.trim() || null,
          minAmount,
          maxAmount,
          interestRate,
          minDur,
          maxDur,
          freq,
          statusVal,
          eligibility?.trim() || null,
          required_documents?.trim() || null,
        ],
      )
    } catch (insertErr) {
      if (insertErr.code === '42501') {
        return res.status(500).json({
          error: 'Database permission denied for loan_products. Migration 005 must be executed in Supabase.',
          code: 'PERMISSION_DENIED',
        })
      }
      if (insertErr.code === '23505') {
        return res.status(400).json({
          error: `A loan product named "${nameTrimmed}" already exists.`,
          code: 'DUPLICATE_NAME',
        })
      }
      // Fallback if schema lacks min_duration / eligibility columns
      if (insertErr.message?.includes('column') || insertErr.code === '42703') {
        info = await run(
          `INSERT INTO loan_products
            (name, description, min_amount, max_amount, interest_rate, max_duration, repayment_frequency, status)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
          [nameTrimmed, description?.trim() || null, minAmount, maxAmount, interestRate, maxDur, freq, statusVal],
        )
      } else {
        throw insertErr
      }
    }

    await writeAudit({
      userId: req.user.sub,
      userName: req.user.name,
      action: 'LOAN_PRODUCT_CREATED',
      description: `Created loan product ${nameTrimmed} (${minAmount} - ${maxAmount} RWF, ${interestRate}%)`,
      relatedRecord: `loan_product:${nameTrimmed}`,
    })

    const row = await queryOne('SELECT * FROM loan_products WHERE id = ?', [info.lastInsertRowid])
    res.status(201).json({ loanProduct: mapProduct(row) })
  } catch (e) {
    if (e.code === '42501') {
      return res.status(500).json({
        error: 'Database permission denied for loan_products. Migration 005 must be executed in Supabase.',
      })
    }
    handleError(res, e)
  }
})

router.put('/:id', requireAuth, requireRole('super_admin', 'manager'), async (req, res) => {
  try {
    const existing = await queryOne('SELECT * FROM loan_products WHERE id = ?', [req.params.id])
    if (!existing) return res.status(404).json({ error: 'Loan product not found.' })

    const {
      name,
      description,
      min_amount,
      max_amount,
      interest_rate,
      min_duration,
      max_duration,
      repayment_frequency,
      status,
      eligibility,
      required_documents,
    } = req.body || {}

    const nameTrimmed = name !== undefined ? String(name).trim() : existing.name
    if (!nameTrimmed) return res.status(400).json({ error: 'Loan product name is required.' })

    const minAmount = min_amount !== undefined ? Math.max(0, Number(min_amount) || 0) : Number(existing.min_amount)
    const maxAmount = max_amount !== undefined ? Math.max(0, Number(max_amount) || 0) : Number(existing.max_amount)
    if (maxAmount > 0 && maxAmount < minAmount) {
      return res.status(400).json({ error: 'Maximum loan amount cannot be less than minimum amount.' })
    }

    const interestRate = interest_rate !== undefined ? Math.max(0, Number(interest_rate) || 0) : Number(existing.interest_rate)
    const minDur = min_duration !== undefined ? Math.max(1, Math.trunc(Number(min_duration) || 1)) : Number(existing.min_duration || 1)
    const maxDur = max_duration !== undefined ? Math.max(minDur, Math.trunc(Number(max_duration) || 6)) : Number(existing.max_duration || 6)
    const freq = repayment_frequency !== undefined ? repayment_frequency : existing.repayment_frequency
    const statusVal = status !== undefined ? (status === 'inactive' ? 'inactive' : 'active') : existing.status

    try {
      await run(
        `UPDATE loan_products SET
          name = ?, description = ?, min_amount = ?, max_amount = ?, interest_rate = ?,
          min_duration = ?, max_duration = ?, repayment_frequency = ?, status = ?,
          eligibility = ?, required_documents = ?
         WHERE id = ?`,
        [
          nameTrimmed,
          description !== undefined ? description?.trim() || null : existing.description,
          minAmount,
          maxAmount,
          interestRate,
          minDur,
          maxDur,
          freq,
          statusVal,
          eligibility !== undefined ? eligibility?.trim() || null : existing.eligibility || null,
          required_documents !== undefined ? required_documents?.trim() || null : existing.required_documents || null,
          req.params.id,
        ],
      )
    } catch (updateErr) {
      if (updateErr.code === '42501') {
        return res.status(500).json({
          error: 'Database permission denied for loan_products. Migration 005 must be executed in Supabase.',
        })
      }
      if (updateErr.code === '23505') {
        return res.status(400).json({
          error: `A loan product named "${nameTrimmed}" already exists.`,
        })
      }
      if (updateErr.message?.includes('column') || updateErr.code === '42703') {
        await run(
          `UPDATE loan_products SET
            name = ?, description = ?, min_amount = ?, max_amount = ?, interest_rate = ?,
            max_duration = ?, repayment_frequency = ?, status = ?
           WHERE id = ?`,
          [
            nameTrimmed,
            description !== undefined ? description?.trim() || null : existing.description,
            minAmount,
            maxAmount,
            interestRate,
            maxDur,
            freq,
            statusVal,
            req.params.id,
          ],
        )
      } else {
        throw updateErr
      }
    }

    await writeAudit({
      userId: req.user.sub,
      userName: req.user.name,
      action: 'LOAN_PRODUCT_UPDATED',
      description: `Updated loan product ${nameTrimmed}`,
      relatedRecord: `loan_product:${nameTrimmed}`,
    })

    const row = await queryOne('SELECT * FROM loan_products WHERE id = ?', [req.params.id])
    res.json({ loanProduct: mapProduct(row) })
  } catch (e) {
    handleError(res, e)
  }
})

router.patch('/:id/status', requireAuth, requireRole('super_admin', 'manager'), async (req, res) => {
  try {
    const { status } = req.body || {}
    if (!['active', 'inactive'].includes(status)) {
      return res.status(400).json({ error: 'Status must be active or inactive.' })
    }
    const product = await queryOne('SELECT * FROM loan_products WHERE id = ?', [req.params.id])
    if (!product) return res.status(404).json({ error: 'Loan product not found.' })

    await run('UPDATE loan_products SET status = ? WHERE id = ?', [status, req.params.id])
    await writeAudit({
      userId: req.user.sub,
      userName: req.user.name,
      action: 'LOAN_PRODUCT_STATUS_CHANGED',
      description: `Changed loan product ${product.name} status to ${status}`,
      relatedRecord: `loan_product:${product.name}`,
    })
    const updated = await queryOne('SELECT * FROM loan_products WHERE id = ?', [req.params.id])
    res.json({ loanProduct: mapProduct(updated) })
  } catch (e) {
    handleError(res, e)
  }
})

router.delete('/:id', requireAuth, requireRole('super_admin', 'manager'), async (req, res) => {
  try {
    const product = await queryOne('SELECT * FROM loan_products WHERE id = ?', [req.params.id])
    if (!product) return res.status(404).json({ error: 'Loan product not found.' })

    // Safe deactivation instead of permanent deletion to preserve all historical records
    // and strictly adhere to database privileges (no DELETE on loan_products).
    await run("UPDATE loan_products SET status = 'inactive' WHERE id = ?", [req.params.id])
    await writeAudit({
      userId: req.user.sub,
      userName: req.user.name,
      action: 'LOAN_PRODUCT_DEACTIVATED',
      description: `Deactivated loan product "${product.name}" instead of permanent deletion`,
      relatedRecord: `loan_product:${product.name}`,
    })
    const updated = await queryOne('SELECT * FROM loan_products WHERE id = ?', [req.params.id])
    res.json({
      success: true,
      message: `Loan product "${product.name}" deactivated successfully.`,
      loanProduct: mapProduct(updated),
    })
  } catch (e) {
    handleError(res, e)
  }
})

export default router
