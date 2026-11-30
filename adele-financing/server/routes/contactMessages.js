import { Router } from 'express'
import { queryAll, queryOne, run } from '../db.js'
import { requireAuth, requireRole, handleError } from '../auth.js'
import { writeAudit } from '../utils.js'
import { clientIp } from '../rateLimit.js'
import { sendContactReplyEmail } from '../email.js'

const router = Router()

// Only staff who run the company read the visitor inbox. Finance officers have
// no business seeing it and loan officers already get inquiries through their
// applications. The public submission below is deliberately unauthenticated.
const MESSAGE_ROLES = ['super_admin', 'manager']

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/
const VALID_STATUSES = new Set(['new', 'read', 'archived'])

/**
 * Rejects markup and control characters in anonymous user input. The message
 * text and headers are rendered back inside the LMS inbox, so they are
 * validated the same way as the public application form rather than encoded
 * on the way out.
 * @param {string} value
 * @param {number} maxLength
 * @param {boolean} [allowPunctuation] allow , . ; : ' ( ) / & ? ! % # + - _ @
 */
function isSafeText(value, maxLength, allowPunctuation = false) {
  const text = String(value ?? '')
  if (!text || text.length > maxLength) return false
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001F\u007F<>]/.test(text)) return false
  const punctuated = new RegExp('^[\\p{L}\\p{N}\\p{M} ,.;:\'()/&?!%#+@_-]+$', 'u')
  const simple = /^[\p{L}\p{M} '-.]+$/u
  return (allowPunctuation ? punctuated : simple).test(text)
}

/**
 * Sanitizes rich-text HTML from the admin reply composer using a strict tag allowlist.
 * Strips all attributes, scripts, styles, event handlers, and unsafe tags.
 */
export function sanitizeReplyHtml(rawHtml) {
  const input = String(rawHtml ?? '').trim()
  if (!input) return ''

  // Remove script/style/iframe/object/embed blocks completely including content
  let cleaned = input
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, '')
    .replace(/<\s*(script|style|iframe|object|embed|svg|math)[^>]*\/?\s*>/gi, '')

  const ALLOWED_TAGS = new Set(['p', 'br', 'b', 'strong', 'i', 'em', 'u', 'ul', 'ol', 'li', 'div'])

  cleaned = cleaned.replace(/<\/?([a-zA-Z0-9]+)(?:\s[^>]*)?\/?>/g, (match, tagName) => {
    const tag = tagName.toLowerCase()
    if (!ALLOWED_TAGS.has(tag)) return ''
    if (match.startsWith('</')) return `</${tag}>`
    if (tag === 'br') return '<br/>'
    return `<${tag}>`
  })

  // Remove any stray control chars except newline/tab
  // eslint-disable-next-line no-control-regex
  cleaned = cleaned.replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g, '')
  return cleaned.trim()
}

export function htmlToPlainText(html) {
  return String(html ?? '')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\/\s*(p|div|li)\s*>/gi, '\n')
    .replace(/<\s*li\s*>/gi, '• ')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

// Public submissions are spam magnets once the domain is known. A modest
// per-IP budget keeps the inbox usable without a second service: 5 messages
// per hour is far more than any legitimate visitor sends.
const RATE_MAX = 5
const RATE_WINDOW_MS = 60 * 60 * 1000
const submissions = new Map()

function allowSubmission(ip) {
  const now = Date.now()
  const times = (submissions.get(ip) || []).filter((t) => now - t < RATE_WINDOW_MS)
  if (times.length >= RATE_MAX) {
    submissions.set(ip, times)
    return false
  }
  times.push(now)
  submissions.set(ip, times)
  return true
}

// Staff email reply rate limit: max 20 replies per 15 minutes per staff/IP
const REPLY_RATE_MAX = 20
const REPLY_RATE_WINDOW_MS = 15 * 60 * 1000
const replyAttempts = new Map()

function allowStaffReply(key) {
  const now = Date.now()
  const times = (replyAttempts.get(key) || []).filter((t) => now - t < REPLY_RATE_WINDOW_MS)
  if (times.length >= REPLY_RATE_MAX) {
    replyAttempts.set(key, times)
    return false
  }
  times.push(now)
  replyAttempts.set(key, times)
  return true
}

if (typeof process !== 'undefined' && process.release?.name === 'node') {
  try {
    const interval = setInterval(() => {
      const now = Date.now()
      for (const [ip, times] of submissions) {
        const live = times.filter((t) => now - t < RATE_WINDOW_MS)
        if (live.length === 0) submissions.delete(ip)
        else submissions.set(ip, live)
      }
      for (const [k, times] of replyAttempts) {
        const live = times.filter((t) => now - t < REPLY_RATE_WINDOW_MS)
        if (live.length === 0) replyAttempts.delete(k)
        else replyAttempts.set(k, live)
      }
    }, RATE_WINDOW_MS)
    if (interval && typeof interval.unref === 'function') interval.unref()
  } catch {
    // Ignore timer errors in restricted runtimes
  }
}

// Public submission from the Contact page (authenticated or not — visitors
// are anonymous).
router.post('/', async (req, res) => {
  try {
    const ip = clientIp(req)
    if (!allowSubmission(ip)) {
      res.setHeader('Retry-After', '3600')
      return res
        .status(429)
        .json({ error: 'Too many messages sent from this device. Please try again later.' })
    }

    const { name, email, subject, message } = req.body || {}
    const nameValue = String(name ?? '').trim()
    const emailValue = String(email ?? '').trim()
    const subjectValue = String(subject ?? '').trim()
    const messageValue = String(message ?? '').trim()

    if (!nameValue || !emailValue || !subjectValue || !messageValue) {
      return res.status(400).json({ error: 'All fields are required.' })
    }
    if (!isSafeText(nameValue, 120)) {
      return res
        .status(400)
        .json({ error: 'Name may only contain letters, spaces, hyphens and apostrophes.' })
    }
    if (!EMAIL_RE.test(emailValue) || emailValue.length > 255) {
      return res.status(400).json({ error: 'Please enter a valid email address.' })
    }
    if (!isSafeText(subjectValue, 160, true)) {
      return res.status(400).json({ error: 'Subject contains unsupported characters.' })
    }
    if (messageValue.length < 10 || !isSafeText(messageValue, 2000, true)) {
      return res.status(400).json({ error: 'Message must be at least 10 characters.' })
    }

    const info = await run(
      `INSERT INTO contact_messages (name, email, subject, message, status)
       VALUES (?, ?, ?, ?, 'new')`,
      [nameValue, emailValue, subjectValue, messageValue],
    )

    await writeAudit({
      action: 'CONTACT_MESSAGE_RECEIVED',
      description: `Website message from ${nameValue} <${emailValue}>: ${subjectValue}`,
      relatedRecord: `message:${info.lastInsertRowid}`,
    })

    res.status(201).json({
      success: true,
      message: "Thanks for reaching out! We'll get back to you within one business day.",
    })
  } catch (e) {
    handleError(res, e)
  }
})

// Staff inbox with status filter, search, and per-status counts so the page
// can show tab badges without a second round trip.
router.get('/', requireAuth, requireRole(...MESSAGE_ROLES), async (req, res) => {
  try {
    const { status, search } = req.query
    const where = []
    const params = {}
    if (status === 'replied') {
      where.push('(cm.replied_at IS NOT NULL OR EXISTS (SELECT 1 FROM contact_message_replies r WHERE r.contact_message_id = cm.id AND r.delivery_status IN (\'accepted\', \'delivered\')))')
    } else if (status && VALID_STATUSES.has(status)) {
      where.push('cm.status = @status')
      params.status = status
    }
    if (search && String(search).trim()) {
      where.push('(cm.name LIKE @search OR cm.email LIKE @search OR cm.subject LIKE @search)')
      params.search = `%${String(search).trim()}%`
    }
    const clause = where.length ? ` WHERE ${where.join(' AND ')}` : ''

    const rows = await queryAll(
      `SELECT cm.id, cm.name, cm.email, cm.subject, cm.message, cm.status, cm.created_at, cm.replied_at,
              (SELECT COUNT(*) FROM contact_message_replies r
               WHERE r.contact_message_id = cm.id AND r.delivery_status IN ('accepted', 'delivered')) AS reply_count
       FROM contact_messages cm${clause}
       ORDER BY
         CASE cm.status WHEN 'new' THEN 0 WHEN 'read' THEN 1 ELSE 2 END,
         cm.created_at DESC
       LIMIT 500`,
      params,
    )

    const counts = await queryOne(
      `SELECT
         SUM(CASE WHEN cm.status = 'new' THEN 1 ELSE 0 END) AS new_count,
         SUM(CASE WHEN cm.status = 'read' THEN 1 ELSE 0 END) AS read_count,
         SUM(CASE WHEN cm.status = 'archived' THEN 1 ELSE 0 END) AS archived_count,
         SUM(CASE WHEN cm.replied_at IS NOT NULL OR EXISTS (
           SELECT 1 FROM contact_message_replies r
           WHERE r.contact_message_id = cm.id AND r.delivery_status IN ('accepted', 'delivered')
         ) THEN 1 ELSE 0 END) AS replied_count,
         COUNT(*) AS total_count
       FROM contact_messages cm`,
    )

    res.json({
      messages: rows.map((r) => ({ ...r, reply_count: Number(r.reply_count || 0) })),
      counts: {
        new: Number(counts?.new_count || 0),
        read: Number(counts?.read_count || 0),
        archived: Number(counts?.archived_count || 0),
        replied: Number(counts?.replied_count || 0),
        total: Number(counts?.total_count || 0),
      },
    })
  } catch (e) {
    handleError(res, e)
  }
})

// Conversation history for a contact message
router.get('/:id/replies', requireAuth, requireRole(...MESSAGE_ROLES), async (req, res) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid message id.' })
    }

    const msg = await queryOne('SELECT id FROM contact_messages WHERE id = ?', [id])
    if (!msg) return res.status(404).json({ error: 'Message not found.' })

    const replies = await queryAll(
      `SELECT r.id, r.contact_message_id, r.staff_user_id, u.full_name AS staff_name,
              r.recipient_email, r.subject, r.reply_content, r.reply_html,
              r.provider_message_id, r.delivery_status, r.sent_at
       FROM contact_message_replies r
       LEFT JOIN users u ON u.id = r.staff_user_id
       WHERE r.contact_message_id = ?
       ORDER BY r.sent_at ASC, r.id ASC`,
      [id],
    )

    res.json({ replies })
  } catch (e) {
    handleError(res, e)
  }
})

// Send an authenticated email reply via Resend API and record reply history
router.post('/:id/reply', requireAuth, requireRole(...MESSAGE_ROLES), async (req, res) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid message id.' })
    }

    const rateKey = `staff:${req.user?.id || '0'}:${clientIp(req)}`
    if (!allowStaffReply(rateKey)) {
      res.setHeader('Retry-After', '900')
      return res.status(429).json({ error: 'Too many email replies sent recently. Please wait a few minutes.' })
    }

    // Retrieve recipient email directly from database (never trust client-supplied email)
    const msg = await queryOne(
      'SELECT id, name, email, subject, message, status FROM contact_messages WHERE id = ?',
      [id],
    )
    if (!msg) return res.status(404).json({ error: 'Message not found.' })
    if (!EMAIL_RE.test(String(msg.email || ''))) {
      return res.status(400).json({ error: 'The stored contact email address is invalid.' })
    }

    const { subject, html, text } = req.body || {}
    const subjectValue = String(subject ?? '').trim()
    // eslint-disable-next-line no-control-regex
    if (!subjectValue || subjectValue.length > 255 || /[\r\n\u0000-\u001F\u007F]/.test(subjectValue)) {
      return res.status(400).json({ error: 'Please enter a valid email subject (max 255 characters).' })
    }

    const sanitizedHtml = sanitizeReplyHtml(html)
    const plainText = htmlToPlainText(sanitizedHtml) || String(text ?? '').trim()
    if (!plainText || plainText.length < 2) {
      return res.status(400).json({ error: 'Reply message cannot be empty.' })
    }
    if (plainText.length > 10000 || sanitizedHtml.length > 20000) {
      return res.status(400).json({ error: 'Reply message is too long (maximum 10,000 characters).' })
    }

    // Prevent accidental duplicate submissions within 60 seconds
    const recentDup = await queryOne(
      `SELECT id, provider_message_id, delivery_status FROM contact_message_replies
       WHERE contact_message_id = ? AND subject = ? AND reply_content = ?
         AND sent_at > NOW() - INTERVAL '60 seconds'
       ORDER BY id DESC LIMIT 1`,
      [id, subjectValue, plainText],
    )
    if (recentDup) {
      return res.status(409).json({
        error: 'This exact reply was already submitted moments ago.',
        code: 'DUPLICATE_REPLY',
        provider_message_id: recentDup.provider_message_id,
      })
    }

    // Configurable Reply-To: env.EMAIL_REPLY_TO -> settings.company_email -> default
    let replyTo = process.env.EMAIL_REPLY_TO || ''
    if (!replyTo) {
      try {
        const setting = await queryOne('SELECT value FROM settings WHERE "key" = ?', ['company_email'])
        if (setting?.value && EMAIL_RE.test(setting.value.trim())) {
          replyTo = setting.value.trim()
        }
      } catch {
        // Fallback to default reply-to when settings table is unavailable
      }
    }

    // Step 1: Pre-send database insertion with 'sending' status.
    // This verifies database and sequence permissions BEFORE sending an email,
    // ensuring we fail-fast before calling Resend if the database is inaccessible.
    let replyRecordId = null
    try {
      const insertInfo = await run(
        `INSERT INTO contact_message_replies
          (contact_message_id, staff_user_id, recipient_email, subject, reply_content, reply_html, provider_message_id, delivery_status)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'sending')`,
        [
          id,
          req.user.id,
          msg.email,
          subjectValue,
          plainText,
          sanitizedHtml || null,
          null,
        ],
      )
      replyRecordId = insertInfo.lastInsertRowid
    } catch (preDbErr) {
      console.error('Pre-send reply record insertion failed:', preDbErr)
      return res.status(500).json({
        error: `Database permission or connection issue before sending: ${preDbErr.message || 'Unable to create reply record.'}`,
        code: preDbErr.code || 'DB_PRE_SEND_ERROR',
      })
    }

    // Step 2: Dispatch email through Resend API.
    let sendResult
    try {
      sendResult = await sendContactReplyEmail({
        toEmail: msg.email,
        toName: msg.name,
        subject: subjectValue,
        textContent: plainText,
        htmlBody: sanitizedHtml || undefined,
        replyTo: replyTo || undefined,
      })
    } catch (sendErr) {
      // Mark record failed if provider rejected
      if (replyRecordId) {
        await run(
          `UPDATE contact_message_replies SET delivery_status = 'failed' WHERE id = ?`,
          [replyRecordId],
        ).catch(() => {})
      }
      if (sendErr?.statusCode) {
        return res.status(sendErr.statusCode).json({ error: sendErr.message, code: sendErr.code })
      }
      return res.status(502).json({
        error: sendErr.message || 'Failed to dispatch email through provider.',
        code: 'EMAIL_DISPATCH_FAILED',
      })
    }

    // Step 3: Post-send database updates.
    // Resend has officially accepted the email. Even if post-send logging fails,
    // we MUST NOT falsely report delivery failure to the administrator.
    let postDbOk = true
    try {
      if (replyRecordId) {
        await run(
          `UPDATE contact_message_replies
           SET provider_message_id = ?, delivery_status = 'accepted'
           WHERE id = ?`,
          [sendResult.providerMessageId, replyRecordId],
        )
      } else {
        // Fallback insert if replyRecordId was not returned
        const fbInsert = await run(
          `INSERT INTO contact_message_replies
            (contact_message_id, staff_user_id, recipient_email, subject, reply_content, reply_html, provider_message_id, delivery_status)
           VALUES (?, ?, ?, ?, ?, ?, ?, 'accepted')`,
          [
            id,
            req.user.id,
            msg.email,
            subjectValue,
            plainText,
            sanitizedHtml || null,
            sendResult.providerMessageId,
          ],
        )
        replyRecordId = fbInsert.lastInsertRowid
      }

      await run(
        `UPDATE contact_messages
         SET replied_at = NOW(),
             status = CASE WHEN status = 'new' THEN 'read' ELSE status END
         WHERE id = ?`,
        [id],
      ).catch((updErr) => {
        console.warn('contact_messages replied_at update failed, falling back:', updErr.message)
        return run("UPDATE contact_messages SET status = 'read' WHERE id = ?", [id]).catch(() => {})
      })

      await writeAudit({
        userId: req.user?.id ?? null,
        userName: req.user?.name || 'System',
        action: 'CONTACT_MESSAGE_REPLIED',
        description: `Sent email reply to ${msg.email} for message ${id} (provider ID: ${sendResult.providerMessageId})`,
        relatedRecord: `message:${id}`,
      }).catch((auditErr) => console.warn('Audit logging failed for reply:', auditErr.message))
    } catch (postDbErr) {
      postDbOk = false
      console.error('Post-send DB update failed after Resend accepted email:', postDbErr)
    }

    let saved = null
    if (replyRecordId) {
      saved = await queryOne(
        `SELECT r.id, r.contact_message_id, r.staff_user_id, u.full_name AS staff_name,
                r.recipient_email, r.subject, r.reply_content, r.reply_html,
                r.provider_message_id, r.delivery_status, r.sent_at
         FROM contact_message_replies r
         LEFT JOIN users u ON u.id = r.staff_user_id
         WHERE r.id = ?`,
        [replyRecordId],
      ).catch(() => null)
    }

    res.status(200).json({
      success: true,
      accepted: true,
      delivery_status: sendResult.deliveryStatus || 'accepted',
      provider_message_id: sendResult.providerMessageId,
      reply: saved || {
        id: replyRecordId,
        contact_message_id: id,
        staff_user_id: req.user.id,
        staff_name: req.user.name,
        recipient_email: msg.email,
        subject: subjectValue,
        reply_content: plainText,
        reply_html: sanitizedHtml || null,
        provider_message_id: sendResult.providerMessageId,
        delivery_status: 'accepted',
        sent_at: new Date().toISOString(),
      },
      db_synced: postDbOk,
    })
  } catch (e) {
    if (e?.statusCode) {
      return res.status(e.statusCode).json({ error: e.message })
    }
    handleError(res, e)
  }
})

/**
 * Reconcile a sent email reply with its Resend provider message ID without re-sending.
 * Used when an email was already delivered via Resend but requires database alignment.
 */
router.post('/:id/reconcile', requireAuth, requireRole(...MESSAGE_ROLES), async (req, res) => {
  try {
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid message id.' })
    }

    const msg = await queryOne('SELECT id, name, email, subject FROM contact_messages WHERE id = ?', [id])
    if (!msg) return res.status(404).json({ error: 'Contact message not found.' })

    const { provider_message_id, subject, text, delivery_status = 'delivered' } = req.body || {}
    const providerId = String(provider_message_id ?? '').trim()
    if (!providerId) {
      return res.status(400).json({ error: 'provider_message_id is required for reconciliation.' })
    }

    // Check if already reconciled
    const existing = await queryOne(
      'SELECT id, provider_message_id FROM contact_message_replies WHERE provider_message_id = ?',
      [providerId],
    )
    if (existing) {
      return res.json({
        success: true,
        message: 'This email reply is already recorded in history.',
        reply_id: existing.id,
      })
    }

    const replySubject = subject || `Re: ${msg.subject || 'ADELE Financing Inquiry'}`
    const replyContent =
      text || 'Congratulations! The ADELE Financing email notification system has been successfully connected to Resend.'

    const insertInfo = await run(
      `INSERT INTO contact_message_replies
        (contact_message_id, staff_user_id, recipient_email, subject, reply_content, reply_html, provider_message_id, delivery_status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        req.user.id,
        msg.email,
        replySubject,
        replyContent,
        `<p>${replyContent}</p>`,
        providerId,
        delivery_status,
      ],
    )

    await run(
      `UPDATE contact_messages
       SET replied_at = NOW(), status = CASE WHEN status = 'new' THEN 'read' ELSE status END
       WHERE id = ?`,
      [id],
    ).catch(() => {})

    await writeAudit({
      userId: req.user.id,
      userName: req.user.name,
      action: 'RECONCILE_CONTACT_REPLY',
      description: `Reconciled delivered email reply for message ${id} (Resend ID: ${providerId})`,
      relatedRecord: `message:${id}`,
    }).catch(() => {})

    const saved = await queryOne(
      `SELECT r.id, r.contact_message_id, r.staff_user_id, u.full_name AS staff_name,
              r.recipient_email, r.subject, r.reply_content, r.reply_html,
              r.provider_message_id, r.delivery_status, r.sent_at
       FROM contact_message_replies r
       LEFT JOIN users u ON u.id = r.staff_user_id
       WHERE r.id = ?`,
      [insertInfo.lastInsertRowid],
    )

    res.json({
      success: true,
      message: 'Email reply reconciled successfully.',
      reply: saved,
    })
  } catch (e) {
    if (e.code === '42501') {
      return res.status(500).json({
        error: `Database permission denied: ${e.message}`,
        code: 'DB_PERMISSION_DENIED',
      })
    }
    handleError(res, e)
  }
})

// Mark a message read / unread / archived. Nothing is ever deleted, so the
// inbox keeps a history staff can restore from.
router.put('/:id/status', requireAuth, requireRole(...MESSAGE_ROLES), async (req, res) => {
  try {
    const { status } = req.body || {}
    if (typeof status !== 'string' || !VALID_STATUSES.has(status)) {
      return res.status(400).json({ error: 'Status must be new, read or archived.' })
    }
    const id = Number(req.params.id)
    if (!Number.isInteger(id) || id < 1) {
      return res.status(400).json({ error: 'Invalid message id.' })
    }

    const row = await queryOne(
      'SELECT id, name, subject, status FROM contact_messages WHERE id = ?',
      [id],
    )
    if (!row) return res.status(404).json({ error: 'Message not found.' })
    if (row.status === status) {
      return res.json({ success: true, id, status })
    }

    await run('UPDATE contact_messages SET status = ? WHERE id = ?', [status, id])
    await writeAudit({
      userId: req.user?.id ?? null,
      userName: req.user?.name || 'System',
      action: 'CONTACT_MESSAGE_STATUS',
      description: `Marked message ${id} (${row.name}: ${row.subject}) as ${status}`,
      relatedRecord: `message:${id}`,
    })

    res.json({ success: true, id, status })
  } catch (e) {
    handleError(res, e)
  }
})

export default router
