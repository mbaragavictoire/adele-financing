/**
 * Integration & Unit Tests for ADELE Integrated Admin Email Reply System.
 */
import assert from 'node:assert/strict'
import { translateSql, configureDatabase } from '../server/db.js'
import { sanitizeReplyHtml, htmlToPlainText } from '../server/routes/contactMessages.js'
import { sendContactReplyEmail } from '../server/email.js'

configureDatabase({ schema: 'adele_private' })

let passed = 0
let failed = 0

async function runTest(name, fn) {
  try {
    await fn()
    console.log(`[PASS] ${name}`)
    passed++
  } catch (err) {
    console.error(`[FAIL] ${name}: ${err.message}`)
    failed++
  }
}

await runTest('sanitizeReplyHtml preserves safe formatting tags and strips attributes', () => {
  const dirty = '<p class="x" onclick="alert(1)">Hello <strong>World</strong></p><ul><li>Item 1</li></ul><script>evil()</script><iframe src="x"></iframe>'
  const clean = sanitizeReplyHtml(dirty)
  assert.equal(clean, '<p>Hello <strong>World</strong></p><ul><li>Item 1</li></ul>')
})

await runTest('htmlToPlainText extracts readable plain text', () => {
  const html = '<p>Hello <strong>Client</strong>,</p><ul><li>Point A</li><li>Point B</li></ul>'
  const txt = htmlToPlainText(html)
  assert.ok(txt.includes('Hello Client,'))
  assert.ok(txt.includes('• Point A'))
  assert.ok(txt.includes('• Point B'))
})

await runTest('translateSql qualifies contact_message_replies INSERT with RETURNING id', () => {
  const sql = `INSERT INTO contact_message_replies (contact_message_id, staff_user_id, recipient_email, subject, reply_content, reply_html, provider_message_id, delivery_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."contact_message_replies"'))
  assert.ok(text.endsWith('RETURNING id'))
})

await runTest('translateSql qualifies contact_message_replies JOIN users', () => {
  const sql = `SELECT r.id, u.full_name AS staff_name FROM contact_message_replies r LEFT JOIN users u ON u.id = r.staff_user_id WHERE r.contact_message_id = ?`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."contact_message_replies"'))
  assert.ok(text.includes('"adele_private"."users"'))
})

await runTest('translateSql qualifies contact_messages replied_at UPDATE', () => {
  const sql = `UPDATE contact_messages SET replied_at = NOW(), status = CASE WHEN status = 'new' THEN 'read' ELSE status END WHERE id = ?`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."contact_messages"'))
})

await runTest('sendContactReplyEmail fails closed with 503 when RESEND_API_KEY is missing', async () => {
  const prevKey = process.env.RESEND_API_KEY
  delete process.env.RESEND_API_KEY
  let caught = null
  try {
    await sendContactReplyEmail({
      toEmail: 'client@example.com',
      toName: 'Client',
      subject: 'Re: Inquiry',
      textContent: 'Hello',
    })
  } catch (e) {
    caught = e
  } finally {
    if (prevKey !== undefined) process.env.RESEND_API_KEY = prevKey
  }
  assert.ok(caught)
  assert.equal(caught.code, 'EMAIL_NOT_CONFIGURED')
  assert.equal(caught.statusCode, 503)
})

await runTest('sendContactReplyEmail returns accepted + providerMessageId on Resend 200', async () => {
  const prevKey = process.env.RESEND_API_KEY
  const prevFetch = globalThis.fetch
  process.env.RESEND_API_KEY = 're_test_synthetic_key'
  let capturedBody = null

  globalThis.fetch = async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails')
    assert.equal(init.method, 'POST')
    capturedBody = JSON.parse(init.body)
    return new Response(JSON.stringify({ id: 're_msg_987654' }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }

  try {
    const result = await sendContactReplyEmail({
      toEmail: 'client@example.com',
      toName: 'Alice',
      subject: 'Re: Loan Info',
      textContent: 'Thank you for contacting ADELE.',
      htmlBody: '<p>Thank you for contacting <strong>ADELE</strong>.</p>',
      replyTo: 'support@adelefinancing.com',
    })
    assert.equal(result.accepted, true)
    assert.equal(result.providerMessageId, 're_msg_987654')
    assert.equal(result.deliveryStatus, 'accepted')
    assert.equal(capturedBody.reply_to, 'support@adelefinancing.com')
    assert.equal(capturedBody.subject, 'Re: Loan Info')
  } finally {
    globalThis.fetch = prevFetch
    if (prevKey === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = prevKey
  }
})

await runTest('sendContactReplyEmail throws EMAIL_PROVIDER_REJECTED when Resend rejects', async () => {
  const prevKey = process.env.RESEND_API_KEY
  const prevFetch = globalThis.fetch
  process.env.RESEND_API_KEY = 're_test_synthetic_key'

  globalThis.fetch = async () =>
    new Response(JSON.stringify({ message: 'Domain not verified' }), {
      status: 403,
      headers: { 'Content-Type': 'application/json' },
    })

  let caught = null
  try {
    await sendContactReplyEmail({
      toEmail: 'client@example.com',
      toName: 'Alice',
      subject: 'Re: Loan Info',
      textContent: 'Hello',
    })
  } catch (e) {
    caught = e
  } finally {
    globalThis.fetch = prevFetch
    if (prevKey === undefined) delete process.env.RESEND_API_KEY
    else process.env.RESEND_API_KEY = prevKey
  }

  assert.ok(caught)
  assert.equal(caught.code, 'EMAIL_PROVIDER_REJECTED')
  assert.equal(caught.statusCode, 422)
})

await runTest('translateSql qualifies contact_message_replies pre-send INSERT with RETURNING id', () => {
  const sql = `INSERT INTO contact_message_replies (contact_message_id, staff_user_id, recipient_email, subject, reply_content, reply_html, provider_message_id, delivery_status) VALUES (?, ?, ?, ?, ?, ?, ?, 'sending')`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."contact_message_replies"'))
  assert.ok(text.endsWith('RETURNING id'))
})

await runTest('translateSql qualifies post-send UPDATE with provider_message_id and delivery_status', () => {
  const sql = `UPDATE contact_message_replies SET provider_message_id = ?, delivery_status = 'accepted' WHERE id = ?`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."contact_message_replies"'))
  assert.ok(text.includes('delivery_status = \'accepted\''))
})

await runTest('translateSql qualifies reconcile INSERT statement', () => {
  const sql = `INSERT INTO contact_message_replies (contact_message_id, staff_user_id, recipient_email, subject, reply_content, reply_html, provider_message_id, delivery_status) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
  const { text } = translateSql(sql, false)
  assert.ok(text.includes('"adele_private"."contact_message_replies"'))
  assert.ok(text.endsWith('RETURNING id'))
})

console.log(`\nEmail Reply System Tests: ${passed} passed, ${failed} failed`)
if (failed > 0) process.exit(1)
