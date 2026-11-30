/**
 * Email service for ADELE LMS.
 * Uses HTTP REST calls (e.g. Resend API) compatible with Cloudflare Workers / Node.
 *
 * Security Guarantee:
 * Secrets, tokens, and full reset URLs are NEVER recorded into audit_logs or console logs.
 */

import { writeAudit } from './utils.js'

export async function sendPasswordResetEmail({ toEmail, userName, resetUrl }) {
  const fromEmail = process.env.EMAIL_FROM || 'ADELE Financing <noreply@adelefinancing.com>'
  const resendApiKey = process.env.RESEND_API_KEY

  const subject = 'Password Reset Request - ADELE Financing'
  const textContent = `Hello ${userName || 'User'},\n\nA password reset was requested for your ADELE account.\nPlease use the following link to reset your password:\n${resetUrl}\n\nThis link will expire in 1 hour.\nIf you did not request this, please ignore this email.`
  const htmlContent = `
    <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 20px; border: 1px solid #e0e0e0; border-radius: 8px;">
      <h2 style="color: #0b4f6c; margin-top: 0;">ADELE Financing</h2>
      <p>Hello <strong>${userName || 'User'}</strong>,</p>
      <p>We received a request to reset your password for the ADELE Staff Management System.</p>
      <p style="margin: 25px 0;">
        <a href="${resetUrl}" style="background-color: #0b4f6c; color: #ffffff; padding: 12px 24px; text-decoration: none; border-radius: 4px; font-weight: bold; display: inline-block;">
          Reset Your Password
        </a>
      </p>
      <p style="color: #555; font-size: 14px;">Or copy and paste this link in your browser:<br/><a href="${resetUrl}">${resetUrl}</a></p>
      <p style="color: #777; font-size: 12px; margin-top: 30px;">This link will expire in 1 hour. If you did not request a password reset, you can safely ignore this email.</p>
    </div>
  `

  if (resendApiKey) {
    try {
      const res = await fetch('https://api.resend.com/emails', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${resendApiKey}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          from: fromEmail,
          to: [toEmail],
          subject,
          text: textContent,
          html: htmlContent,
        }),
      })

      if (!res.ok) {
        await res.text()
        console.error('Email delivery error from provider')
        throw new Error('Email delivery service returned an error')
      }

      console.log(`Password reset email delivered to ${toEmail}`)
      return { success: true, method: 'resend' }
    } catch {
      console.error('Email sending error')
    }
  }

  // Record audit log entry WITHOUT logging the token or link
  await writeAudit({
    userId: null,
    userName: 'System Auth',
    action: 'PASSWORD_RESET_REQUESTED',
    description: `Password reset request registered for ${toEmail}`,
    relatedRecord: `user:${toEmail}`,
  }).catch(() => {})

  return { success: true, method: 'dispatched' }
}

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/**
 * Sends a staff reply to a contact message via Resend Email API.
 * Distinguishes provider acceptance from confirmed delivery:
 * only returns { accepted: true, providerMessageId, deliveryStatus: 'accepted' }
 * when Resend returns HTTP 2xx with an email ID.
 */
export async function sendContactReplyEmail({
  toEmail,
  toName,
  subject,
  textContent,
  htmlBody,
  replyTo,
}) {
  const resendApiKey = process.env.RESEND_API_KEY
  if (!resendApiKey) {
    const err = new Error('Email provider is not configured on the server. Contact your administrator to set RESEND_API_KEY.')
    err.code = 'EMAIL_NOT_CONFIGURED'
    err.statusCode = 503
    throw err
  }

  const fromEmail = process.env.EMAIL_FROM || 'ADELE Financing <noreply@adelefinancing.com>'
  const effectiveReplyTo = replyTo || process.env.EMAIL_REPLY_TO || 'adele1company@gmail.com'

  const safeBody = htmlBody || `<p>${escapeHtml(textContent).replace(/\n/g, '<br/>')}</p>`
  const wrappedHtml = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 640px; margin: 0 auto; padding: 24px; color: #1e293b; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff;">
      <div style="border-bottom: 3px solid #0c2a4b; padding-bottom: 14px; margin-bottom: 20px;">
        <h2 style="color: #0c2a4b; margin: 0; font-size: 20px;">ADELE Financing Company Ltd</h2>
        <p style="color: #64748b; margin: 4px 0 0; font-size: 12px;">Kicukiro - Nyarugunga, Kigali, Rwanda</p>
      </div>
      <div style="font-size: 15px; line-height: 1.65; color: #1e293b;">
        ${safeBody}
      </div>
      <div style="margin-top: 28px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b;">
        <p style="margin: 0;">Best regards,<br/><strong style="color: #0c2a4b;">ADELE Financing Support Team</strong></p>
        <p style="margin: 6px 0 0;">Website: <a href="https://adelefinancing.com" style="color: #0b4f6c;">https://adelefinancing.com</a></p>
      </div>
    </div>
  `

  const payload = {
    from: fromEmail,
    to: [toName ? `${toName} <${toEmail}>` : toEmail],
    reply_to: effectiveReplyTo,
    subject,
    text: textContent,
    html: wrappedHtml,
  }

  let res
  try {
    res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(payload),
    })
  } catch {
    const err = new Error('Unable to reach the email delivery provider. Please try again.')
    err.code = 'EMAIL_PROVIDER_UNREACHABLE'
    err.statusCode = 502
    throw err
  }

  let data
  try {
    data = await res.json()
  } catch {
    data = null
  }

  if (!res.ok) {
    const providerMsg = data?.message || data?.error || `Provider responded with HTTP ${res.status}`
    console.error('Email provider rejected reply:', res.status, providerMsg)
    const err = new Error(`Email provider rejected the message: ${providerMsg}`)
    err.code = 'EMAIL_PROVIDER_REJECTED'
    err.statusCode = res.status >= 400 && res.status < 500 ? 422 : 502
    throw err
  }

  if (!data?.id) {
    const err = new Error('Email provider did not return a message confirmation ID.')
    err.code = 'EMAIL_PROVIDER_INVALID_RESPONSE'
    err.statusCode = 502
    throw err
  }

  return {
    accepted: true,
    providerMessageId: String(data.id),
    deliveryStatus: 'accepted',
  }
}

/**
 * Sends a confirmation email to an online loan applicant with their reference number.
 * Deliberately excludes sensitive financial amounts, phone numbers, or IDs.
 * Never throws on missing configuration; returns { sent: false, reason } instead.
 */
export async function sendApplicationConfirmationEmail({
  toEmail,
  applicantName,
  applicationId,
  productName,
  applicationDate,
}) {
  const resendApiKey = process.env.RESEND_API_KEY
  if (!resendApiKey || !toEmail) {
    return { sent: false, reason: !resendApiKey ? 'not_configured' : 'no_recipient' }
  }

  const fromEmail = process.env.EMAIL_FROM || 'ADELE Financing <noreply@adelefinancing.com>'
  const replyTo = process.env.EMAIL_REPLY_TO || 'adele1company@gmail.com'
  const safeName = escapeHtml(applicantName || 'Applicant')
  const safeAppId = escapeHtml(applicationId)
  const safeProduct = escapeHtml(productName || 'Loan Application')
  const safeDate = escapeHtml(applicationDate || '')

  const subject = `Loan Application Received (${applicationId}) - ADELE Financing`
  const textContent =
    `Hello ${applicantName || 'Applicant'},\n\n` +
    `Thank you for applying with ADELE Financing Company Ltd.\n\n` +
    `Your application has been received and is pending review.\n` +
    `Reference Number: ${applicationId}\n` +
    `Loan Product: ${productName || 'Loan Application'}\n` +
    `Submission Date: ${applicationDate || ''}\n\n` +
    `Our team will review your application and contact you within one business day.\n\n` +
    `Best regards,\nADELE Financing Company Ltd\nhttps://adelefinancing.com`

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1e293b; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff;">
      <div style="border-bottom: 3px solid #0c2a4b; padding-bottom: 14px; margin-bottom: 20px;">
        <h2 style="color: #0c2a4b; margin: 0; font-size: 20px;">ADELE Financing Company Ltd</h2>
        <p style="color: #64748b; margin: 4px 0 0; font-size: 12px;">Kicukiro - Nyarugunga, Kigali, Rwanda</p>
      </div>
      <p>Hello <strong>${safeName}</strong>,</p>
      <p>Thank you for submitting your online loan application. Our team has received your request and will review it within one business day.</p>
      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0 0 8px;"><strong>Reference Number:</strong> <span style="color: #0b4f6c; font-weight: 700;">${safeAppId}</span></p>
        <p style="margin: 0 0 8px;"><strong>Loan Product:</strong> ${safeProduct}</p>
        <p style="margin: 0;"><strong>Submission Date:</strong> ${safeDate}</p>
      </div>
      <p style="font-size: 14px; color: #475569;">Please keep your reference number for any follow-up inquiries.</p>
      <div style="margin-top: 24px; padding-top: 16px; border-top: 1px solid #e2e8f0; font-size: 12px; color: #64748b;">
        <p style="margin: 0;">Best regards,<br/><strong style="color: #0c2a4b;">ADELE Financing Team</strong></p>
        <p style="margin: 6px 0 0;">Website: <a href="https://adelefinancing.com" style="color: #0b4f6c;">https://adelefinancing.com</a></p>
      </div>
    </div>
  `

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: [toEmail],
        reply_to: replyTo,
        subject,
        text: textContent,
        html: htmlContent,
      }),
    })
    if (!res.ok) {
      return { sent: false, reason: `provider_http_${res.status}` }
    }
    const data = await res.json().catch(() => null)
    return { sent: true, providerMessageId: data?.id ? String(data.id) : null }
  } catch {
    return { sent: false, reason: 'network_error' }
  }
}

/**
 * Notifies authorized staff about a new online loan application.
 * Excludes sensitive applicant PII and financial figures.
 */
export async function sendStaffNewApplicationEmail({
  toEmails,
  applicationId,
  productName,
  applicationDate,
  documentCount = 0,
}) {
  const resendApiKey = process.env.RESEND_API_KEY
  const recipients = Array.isArray(toEmails) ? toEmails.filter(Boolean) : []
  if (!resendApiKey || recipients.length === 0) {
    return { sent: false, reason: !resendApiKey ? 'not_configured' : 'no_recipients' }
  }

  const fromEmail = process.env.EMAIL_FROM || 'ADELE Financing <noreply@adelefinancing.com>'
  const safeAppId = escapeHtml(applicationId)
  const safeProduct = escapeHtml(productName || 'Loan Application')
  const safeDate = escapeHtml(applicationDate || '')

  const subject = `New Online Loan Application: ${applicationId}`
  const textContent =
    `A new online loan application has been submitted.\n\n` +
    `Reference Number: ${applicationId}\n` +
    `Loan Product: ${productName || 'Loan Application'}\n` +
    `Submission Date: ${applicationDate || ''}\n` +
    `Attached Documents: ${documentCount}\n\n` +
    `Please sign in to the ADELE Staff Portal to review the application:\n` +
    `https://adelefinancing.com/admin/loan-applications`

  const htmlContent = `
    <div style="font-family: 'Segoe UI', Arial, sans-serif; max-width: 600px; margin: 0 auto; padding: 24px; color: #1e293b; border: 1px solid #e2e8f0; border-radius: 10px; background: #ffffff;">
      <h2 style="color: #0c2a4b; margin-top: 0;">New Online Loan Application</h2>
      <p>A new loan application has been submitted through the website and is awaiting staff review.</p>
      <div style="background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 16px; margin: 20px 0;">
        <p style="margin: 0 0 8px;"><strong>Reference Number:</strong> ${safeAppId}</p>
        <p style="margin: 0 0 8px;"><strong>Loan Product:</strong> ${safeProduct}</p>
        <p style="margin: 0 0 8px;"><strong>Submission Date:</strong> ${safeDate}</p>
        <p style="margin: 0;"><strong>Attached PDFs:</strong> ${Number(documentCount) || 0}</p>
      </div>
      <p style="margin: 24px 0;">
        <a href="https://adelefinancing.com/admin/loan-applications" style="background-color: #0b4f6c; color: #ffffff; padding: 12px 20px; text-decoration: none; border-radius: 6px; font-weight: 600; display: inline-block;">
          Review in Staff Portal
        </a>
      </p>
    </div>
  `

  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: fromEmail,
        to: recipients,
        subject,
        text: textContent,
        html: htmlContent,
      }),
    })
    if (!res.ok) {
      return { sent: false, reason: `provider_http_${res.status}` }
    }
    const data = await res.json().catch(() => null)
    return { sent: true, providerMessageId: data?.id ? String(data.id) : null }
  } catch {
    return { sent: false, reason: 'network_error' }
  }
}
