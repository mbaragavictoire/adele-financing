import { useEffect, useState, useCallback, useRef } from 'react'
import { api, apiGet, formatDate } from '../../admin/api.js'
import { Empty, Loading } from '../../admin/ui.jsx'
import { useI18n } from '../../i18n/index.jsx'

const TABS = [
  { key: '', labelKey: 'messages.tabAll' },
  { key: 'new', labelKey: 'status.new' },
  { key: 'read', labelKey: 'status.read' },
  { key: 'replied', labelKey: 'messages.tabReplied' },
  { key: 'archived', labelKey: 'messages.tabArchived' },
]

function buildReplySubject(originalSubject) {
  const s = String(originalSubject || '').trim()
  if (!s) return 'Re: ADELE Financing Inquiry'
  return /^re:/i.test(s) ? s : `Re: ${s}`
}

function deliveryStatusLabel(status, t) {
  if (status === 'delivered') return t('messages.statusDelivered')
  if (status === 'failed' || status === 'bounced') return t('messages.statusFailed')
  return t('messages.statusAccepted')
}

function deliveryStatusClass(status) {
  if (status === 'delivered') return 'reply-delivery-delivered'
  if (status === 'failed' || status === 'bounced') return 'reply-delivery-failed'
  return 'reply-delivery-accepted'
}

function Messages() {
  const { t } = useI18n()
  const [messages, setMessages] = useState([])
  const [counts, setCounts] = useState({ total: 0, new: 0, read: 0, replied: 0, archived: 0 })
  const [tab, setTab] = useState('new')
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [successMsg, setSuccessMsg] = useState('')
  const [busyId, setBusyId] = useState(null)
  const [open, setOpen] = useState(null)

  // Conversation reply history state
  const [replies, setReplies] = useState([])
  const [repliesLoading, setRepliesLoading] = useState(false)

  // Email reply composer modal state
  const [replyTarget, setReplyTarget] = useState(null)
  const [replySubject, setReplySubject] = useState('')
  const [replyError, setReplyError] = useState('')
  const [sending, setSending] = useState(false)
  const sendingRef = useRef(false)
  const editorRef = useRef(null)

  // Reconciliation modal state (for emails already accepted by Resend)
  const [reconcileTarget, setReconcileTarget] = useState(null)
  const [reconcileProviderId, setReconcileProviderId] = useState('')
  const [reconcileError, setReconcileError] = useState('')
  const [reconcileBusy, setReconcileBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = {}
      if (tab) params.status = tab
      if (search.trim()) params.search = search.trim()
      const data = await apiGet('/contact', params)
      setMessages(data.messages || [])
      setCounts(data.counts || {})
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [tab, search])

  useEffect(() => {
    const timer = setTimeout(load, 300)
    return () => clearTimeout(timer)
  }, [load])

  const loadReplies = useCallback(async (messageId) => {
    setRepliesLoading(true)
    try {
      const data = await apiGet(`/contact/${messageId}/replies`)
      setReplies(data.replies || [])
    } catch {
      setReplies([])
    } finally {
      setRepliesLoading(false)
    }
  }, [])

  async function setStatus(msg, status) {
    setBusyId(msg.id)
    setError('')
    try {
      await api(`/contact/${msg.id}/status`, { method: 'PUT', body: { status } })
      if (open?.id === msg.id) {
        if (status === 'archived' || status === 'new') {
          setOpen(null)
        } else {
          setOpen((prev) => (prev ? { ...prev, status } : null))
        }
      }
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusyId(null)
    }
  }

  const openMessage = (msg) => {
    setOpen(msg)
    setSuccessMsg('')
    loadReplies(msg.id)
    if (msg.status === 'new') {
      setStatus(msg, 'read')
    }
  }

  const openReplyModal = (msg) => {
    setReplyTarget(msg)
    setReplySubject(buildReplySubject(msg.subject))
    setReplyError('')
    setSuccessMsg('')
    setTimeout(() => {
      if (editorRef.current) {
        editorRef.current.innerHTML = ''
        editorRef.current.focus()
      }
    }, 30)
  }

  const closeReplyModal = () => {
    if (sending) return
    setReplyTarget(null)
    setReplyError('')
  }

  const applyFormat = (cmd) => {
    if (!editorRef.current || sending) return
    editorRef.current.focus()
    document.execCommand(cmd, false, null)
  }

  const handleSendReply = async (e) => {
    e.preventDefault()
    if (sendingRef.current || !replyTarget) return

    const subjectTrimmed = replySubject.trim()
    if (!subjectTrimmed) {
      setReplyError(t('messages.emptySubjectError'))
      return
    }

    const html = editorRef.current ? editorRef.current.innerHTML : ''
    const plain = editorRef.current ? editorRef.current.innerText.trim() : ''
    if (!plain) {
      setReplyError(t('messages.emptyReplyError'))
      return
    }

    sendingRef.current = true
    setSending(true)
    setReplyError('')

    try {
      const res = await api(`/contact/${replyTarget.id}/reply`, {
        method: 'POST',
        body: {
          subject: subjectTrimmed,
          html,
          text: plain,
        },
      })

      setSuccessMsg(
        `${t('messages.sendSuccess')}${res.provider_message_id ? ` (${res.provider_message_id.slice(0, 12)})` : ''}`,
      )
      setReplyTarget(null)

      if (res.reply) {
        setReplies((prev) => [res.reply, ...prev.filter((r) => r.id !== res.reply.id)])
      }

      if (open?.id === replyTarget.id) {
        setOpen((prev) =>
          prev
            ? {
                ...prev,
                status: prev.status === 'new' ? 'read' : prev.status,
                replied_at: new Date().toISOString(),
                reply_count: (prev.reply_count || 0) + 1,
              }
            : null,
        )
        await loadReplies(replyTarget.id)
      }
      await load()
    } catch (err) {
      setReplyError(err.message || 'Failed to send email.')
    } finally {
      sendingRef.current = false
      setSending(false)
    }
  }

  async function handleReconcileSubmit(e) {
    e.preventDefault()
    if (!reconcileTarget || reconcileBusy) return
    const pid = reconcileProviderId.trim()
    if (!pid) {
      setReconcileError('Please enter the Resend Provider Message ID.')
      return
    }
    setReconcileBusy(true)
    setReconcileError('')
    try {
      const res = await api(`/contact/${reconcileTarget.id}/reconcile`, {
        method: 'POST',
        body: {
          provider_message_id: pid,
          delivery_status: 'delivered',
        },
      })
      setSuccessMsg(`Email reply reconciled successfully (${pid.slice(0, 16)}...)`)
      setReconcileTarget(null)
      setReconcileProviderId('')
      if (res.reply) {
        setReplies((prev) => [res.reply, ...prev.filter((r) => r.id !== res.reply.id)])
      }
      if (open?.id === reconcileTarget.id) {
        setOpen((prev) => (prev ? { ...prev, replied_at: new Date().toISOString(), status: 'read' } : null))
        await loadReplies(reconcileTarget.id)
      }
      await load()
    } catch (err) {
      setReconcileError(err.message || 'Failed to reconcile reply.')
    } finally {
      setReconcileBusy(false)
    }
  }

  const countFor = (key) => (key === '' ? counts.total : counts[key] ?? 0)
  const isReplied = (m) => Boolean(m?.replied_at || Number(m?.reply_count || 0) > 0)

  return (
    <>
      <div className="admin-toolbar">
        <div className="admin-tabs" role="tablist">
          {TABS.map((tabItem) => (
            <button
              key={tabItem.key}
              type="button"
              className={`admin-tab ${tab === tabItem.key ? 'active' : ''}`}
              onClick={() => setTab(tabItem.key)}
            >
              {t(tabItem.labelKey)} ({countFor(tabItem.key)})
            </button>
          ))}
        </div>
        <input
          className="admin-input admin-input-sm"
          placeholder={t('messages.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {error && <div className="admin-alert admin-alert-error">{error}</div>}
      {successMsg && <div className="admin-alert admin-alert-success">{successMsg}</div>}

      {open && (
        <div className="admin-panel message-detail">
          <div className="message-detail-head">
            <div>
              <h3 style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span>{open.subject}</span>
                {isReplied(open) && (
                  <span className="status-badge status-replied">{t('messages.replied')}</span>
                )}
              </h3>
              <div className="message-detail-meta">
                <strong>{open.name}</strong> &lt;{open.email}&gt; ·{' '}
                {formatDate(open.created_at)}
              </div>
            </div>
            <div className="admin-row-actions">
              <button
                type="button"
                className="admin-btn admin-btn-primary"
                onClick={() => openReplyModal(open)}
              >
                ✉️ {t('messages.reply')}
              </button>
              {open.status !== 'new' && (
                <button
                  type="button"
                  className="admin-btn"
                  disabled={busyId === open.id}
                  onClick={() => setStatus(open, 'new')}
                >
                  {open.status === 'read'
                    ? t('messages.markUnread')
                    : t('messages.restore')}
                </button>
              )}
              {open.status !== 'archived' ? (
                <button
                  type="button"
                  className="admin-btn"
                  disabled={busyId === open.id}
                  onClick={() => setStatus(open, 'archived')}
                >
                  {t('messages.archive')}
                </button>
              ) : null}
              <button
                type="button"
                className="admin-btn"
                onClick={() => setOpen(null)}
              >
                {t('messages.close')}
              </button>
            </div>
          </div>

          <div className="message-detail-body">{open.message}</div>

          <div className="reply-history-section">
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
              <h4 className="reply-history-title" style={{ margin: 0 }}>{t('messages.historyTitle')}</h4>
              <button
                type="button"
                className="admin-btn admin-btn-sm"
                style={{ fontSize: 12 }}
                onClick={() => {
                  setReconcileTarget(open)
                  setReconcileProviderId('')
                  setReconcileError('')
                }}
              >
                🔗 Reconcile Resend Delivery
              </button>
            </div>
            {repliesLoading ? (
              <div className="text-muted" style={{ fontSize: 13 }}>
                {t('messages.historyLoading')}
              </div>
            ) : replies.length === 0 ? (
              <div className="text-muted" style={{ fontSize: 13 }}>
                {t('messages.noReplies')}
              </div>
            ) : (
              <div className="reply-history-list">
                {replies.map((r) => (
                  <div key={r.id} className="reply-history-item">
                    <div className="reply-history-meta">
                      <span>
                        <strong>{r.staff_name || 'ADELE Staff'}</strong> → {r.recipient_email} ·{' '}
                        {formatDate(r.sent_at)}
                      </span>
                      <span className={`reply-delivery-badge ${deliveryStatusClass(r.delivery_status)}`}>
                        {deliveryStatusLabel(r.delivery_status, t)}
                      </span>
                    </div>
                    {r.provider_message_id && (
                      <div style={{ fontSize: 11, color: 'var(--text-muted)', fontFamily: 'monospace', margin: '2px 0 6px' }}>
                        Resend ID: {r.provider_message_id}
                      </div>
                    )}
                    <div className="reply-history-subject">{r.subject}</div>
                    {r.reply_html ? (
                      <div
                        className="reply-history-body"
                        dangerouslySetInnerHTML={{ __html: r.reply_html }}
                      />
                    ) : (
                      <div className="reply-history-body" style={{ whiteSpace: 'pre-wrap' }}>
                        {r.reply_content}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      <div className="admin-panel">
        {loading ? (
          <Loading />
        ) : messages.length === 0 ? (
          <Empty message={t('messages.empty')} />
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('ui.date')}</th>
                  <th>{t('messages.from')}</th>
                  <th>{t('messages.subject')}</th>
                  <th>{t('ui.status')}</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {messages.map((m) => (
                  <tr key={m.id}>
                    <td>{formatDate(m.created_at)}</td>
                    <td>
                      <strong>{m.name}</strong>
                      <br />
                      <span className="text-muted">{m.email}</span>
                    </td>
                    <td>{m.subject}</td>
                    <td>
                      <div className="admin-row-actions">
                        <span className={`status-badge status-${m.status}`}>
                          {m.status}
                        </span>
                        {isReplied(m) && (
                          <span className="status-badge status-replied">
                            {t('messages.replied')}
                          </span>
                        )}
                      </div>
                    </td>
                    <td>
                      <button
                        type="button"
                        className="admin-btn"
                        disabled={busyId === m.id}
                        onClick={() => openMessage(m)}
                      >
                        {t('messages.open')}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {replyTarget && (
        <div
          className="admin-modal-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reply-modal-title"
          onClick={(e) => {
            if (e.target === e.currentTarget) closeReplyModal()
          }}
        >
          <div className="admin-modal admin-modal-lg">
            <div className="admin-modal-head">
              <h2 id="reply-modal-title">{t('messages.composeTitle')}</h2>
              <button
                type="button"
                className="admin-modal-close"
                aria-label={t('messages.close')}
                disabled={sending}
                onClick={closeReplyModal}
              >
                ×
              </button>
            </div>

            <form onSubmit={handleSendReply}>
              <div className="admin-modal-body">
                {replyError && <div className="admin-alert admin-alert-error">{replyError}</div>}

                <div className="admin-form-group">
                  <label htmlFor="reply-to-field">{t('messages.to')}</label>
                  <input
                    id="reply-to-field"
                    className="admin-input"
                    type="text"
                    readOnly
                    value={`${replyTarget.name} <${replyTarget.email}>`}
                  />
                </div>

                <div className="admin-form-group">
                  <label htmlFor="reply-subject-field">{t('messages.replySubject')}</label>
                  <input
                    id="reply-subject-field"
                    className="admin-input"
                    type="text"
                    maxLength={255}
                    disabled={sending}
                    value={replySubject}
                    onChange={(e) => setReplySubject(e.target.value)}
                    required
                  />
                </div>

                <div className="reply-original-quote">
                  <div className="reply-original-quote-label">
                    {t('messages.originalMessage')} — {replyTarget.name} ({formatDate(replyTarget.created_at)})
                  </div>
                  <div className="reply-original-quote-body">{replyTarget.message}</div>
                </div>

                <div className="admin-form-group" style={{ marginBottom: 0 }}>
                  <label>{t('messages.yourReply')}</label>
                  <div className="reply-editor-wrap">
                    <div className="reply-editor-toolbar" role="toolbar" aria-label="Formatting">
                      <button
                        type="button"
                        className="reply-editor-btn"
                        title={t('messages.fmtBold')}
                        disabled={sending}
                        onClick={() => applyFormat('bold')}
                      >
                        <strong>B</strong>
                      </button>
                      <button
                        type="button"
                        className="reply-editor-btn"
                        title={t('messages.fmtItalic')}
                        disabled={sending}
                        onClick={() => applyFormat('italic')}
                      >
                        <em>I</em>
                      </button>
                      <button
                        type="button"
                        className="reply-editor-btn"
                        title={t('messages.fmtUnderline')}
                        disabled={sending}
                        onClick={() => applyFormat('underline')}
                      >
                        <u>U</u>
                      </button>
                      <button
                        type="button"
                        className="reply-editor-btn"
                        title={t('messages.fmtBullets')}
                        disabled={sending}
                        onClick={() => applyFormat('insertUnorderedList')}
                      >
                        • List
                      </button>
                      <button
                        type="button"
                        className="reply-editor-btn"
                        title={t('messages.fmtNumbers')}
                        disabled={sending}
                        onClick={() => applyFormat('insertOrderedList')}
                      >
                        1. List
                      </button>
                    </div>
                    <div
                      ref={editorRef}
                      className="reply-editor-area"
                      contentEditable={!sending}
                      role="textbox"
                      aria-multiline="true"
                      data-placeholder={t('messages.replyPlaceholder')}
                    />
                  </div>
                </div>
              </div>

              <div className="admin-modal-foot">
                <button
                  type="button"
                  className="admin-btn"
                  disabled={sending}
                  onClick={closeReplyModal}
                >
                  {t('messages.cancel')}
                </button>
                <button
                  type="submit"
                  className="admin-btn admin-btn-primary"
                  disabled={sending}
                >
                  {sending && <span className="reply-spinner" aria-hidden="true" />}
                  {sending ? t('messages.sending') : t('messages.sendEmail')}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
      {reconcileTarget && (
        <div
          className="admin-modal-overlay"
          role="dialog"
          aria-modal="true"
          onClick={(e) => {
            if (e.target === e.currentTarget && !reconcileBusy) setReconcileTarget(null)
          }}
        >
          <div className="admin-modal" style={{ maxWidth: 520 }}>
            <div className="admin-modal-head">
              <h2>Reconcile Delivered Email</h2>
              <button
                type="button"
                className="admin-modal-close"
                disabled={reconcileBusy}
                onClick={() => setReconcileTarget(null)}
              >
                ✕
              </button>
            </div>
            <form onSubmit={handleReconcileSubmit}>
              <div className="admin-modal-body">
                <p style={{ fontSize: 13, color: 'var(--text-muted)', marginBottom: 16 }}>
                  If an email was already accepted and delivered through Resend, paste its Resend Provider Message ID below to record it in the reply history without resending.
                </p>
                {reconcileError && <div className="admin-alert admin-alert-error">{reconcileError}</div>}
                <div className="admin-form-group">
                  <label>Resend Provider Message ID</label>
                  <input
                    type="text"
                    className="admin-input"
                    placeholder="e.g. 49a3999c-0ce1-4ea6-ab68-af69f11720ee"
                    value={reconcileProviderId}
                    onChange={(e) => setReconcileProviderId(e.target.value)}
                    required
                    autoFocus
                  />
                </div>
              </div>
              <div className="admin-modal-foot">
                <button
                  type="button"
                  className="admin-btn"
                  disabled={reconcileBusy}
                  onClick={() => setReconcileTarget(null)}
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="admin-btn admin-btn-primary"
                  disabled={reconcileBusy || !reconcileProviderId.trim()}
                >
                  {reconcileBusy ? 'Recording…' : 'Record Delivered Reply'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  )
}

export default Messages
