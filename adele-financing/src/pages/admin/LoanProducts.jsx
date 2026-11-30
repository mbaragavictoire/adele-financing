import { useEffect, useState, useCallback } from 'react'
import { api, apiGet, formatCurrency } from '../../admin/api.js'
import { StatusBadge, Empty, Loading } from '../../admin/ui.jsx'
import { useAuth } from '../../admin/AuthContext.jsx'
import { useI18n } from '../../i18n/index.jsx'

const emptyProduct = {
  name: '',
  description: '',
  min_amount: '',
  max_amount: '',
  interest_rate: '',
  min_duration: '1',
  max_duration: '12',
  repayment_frequency: 'Monthly',
  status: 'active',
  eligibility: '',
  required_documents: '',
}

function LoanProducts() {
  const { user } = useAuth()
  const { t } = useI18n()
  const canManage = user?.role === 'super_admin' || user?.role === 'manager'
  const [rows, setRows] = useState([])
  const [loading, setLoading] = useState(true)
  const [search, setSearch] = useState('')
  const [status, setStatus] = useState('')
  const [editing, setEditing] = useState(false)
  const [form, setForm] = useState(emptyProduct)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const params = {}
      if (search) params.search = search
      if (status) params.status = status
      const data = await apiGet('/loan-products', params)
      setRows(data.loanProducts || [])
    } catch (e) {
      setError(e.message)
    } finally {
      setLoading(false)
    }
  }, [search, status])

  useEffect(() => {
    const timer = setTimeout(load, 300)
    return () => clearTimeout(timer)
  }, [load])

  function openNew() {
    setForm(emptyProduct)
    setEditing(true)
    setError('')
  }

  function openEdit(p) {
    setForm({
      id: p.id,
      name: p.name,
      description: p.description || '',
      min_amount: String(p.min_amount ?? ''),
      max_amount: String(p.max_amount ?? ''),
      interest_rate: String(p.interest_rate ?? ''),
      min_duration: String(p.min_duration ?? '1'),
      max_duration: String(p.max_duration ?? '12'),
      repayment_frequency: p.repayment_frequency || 'Monthly',
      status: p.status || 'active',
      eligibility: p.eligibility || '',
      required_documents: p.required_documents || '',
    })
    setEditing(true)
    setError('')
  }

  async function save() {
    setBusy(true)
    setError('')
    try {
      const minAmount = Number(form.min_amount || 0)
      const maxAmount = Number(form.max_amount || 0)
      const minDur = Number(form.min_duration || 1)
      const maxDur = Number(form.max_duration || 6)

      if (!form.name.trim()) {
        throw new Error(t('products.name') + ' is required.')
      }
      if (maxAmount > 0 && maxAmount < minAmount) {
        throw new Error('Maximum amount cannot be less than minimum amount.')
      }
      if (maxDur < minDur) {
        throw new Error('Maximum period cannot be less than minimum period.')
      }

      const payload = {
        ...form,
        name: form.name.trim(),
        min_amount: minAmount,
        max_amount: maxAmount,
        interest_rate: Number(form.interest_rate || 0),
        min_duration: minDur,
        max_duration: maxDur,
      }

      if (form.id) {
        await api(`/loan-products/${form.id}`, { method: 'PUT', body: payload })
      } else {
        await api('/loan-products', { method: 'POST', body: payload })
      }
      setEditing(false)
      await load()
    } catch (e) {
      setError(e.message)
    } finally {
      setBusy(false)
    }
  }

  async function toggleStatus(p) {
    try {
      const nextStatus = p.status === 'active' ? 'inactive' : 'active'
      await api(`/loan-products/${p.id}/status`, {
        method: 'PATCH',
        body: { status: nextStatus },
      })
      await load()
    } catch (e) {
      setError(e.message)
    }
  }

  function change(field, value) {
    setForm((f) => ({ ...f, [field]: value }))
  }

  return (
    <>
      <div className="admin-toolbar">
        <input
          className="admin-input admin-input-sm"
          placeholder={t('products.searchPlaceholder')}
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        <select
          className="admin-select"
          style={{ width: 140 }}
          value={status}
          onChange={(e) => setStatus(e.target.value)}
        >
          <option value="">{t('products.allStatuses')}</option>
          <option value="active">{t('status.active')}</option>
          <option value="inactive">{t('status.inactive')}</option>
        </select>
        <div className="spacer" />
        {canManage && (
          <button className="admin-btn admin-btn-primary" onClick={openNew}>
            {t('products.new')}
          </button>
        )}
      </div>

      {error && <div className="admin-alert admin-alert-error">{error}</div>}

      <div className="admin-panel">
        {loading ? (
          <Loading />
        ) : rows.length === 0 ? (
          <Empty message={t('products.empty')} />
        ) : (
          <div className="admin-table-wrap">
            <table className="admin-table">
              <thead>
                <tr>
                  <th>{t('products.name')}</th>
                  <th>{t('products.minAmount')}</th>
                  <th>{t('products.maxAmount')}</th>
                  <th>{t('products.interestRate')}</th>
                  <th>{t('products.period')}</th>
                  <th>{t('products.frequency')}</th>
                  <th>{t('ui.status')}</th>
                  {canManage && <th>{t('ui.actions')}</th>}
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id}>
                    <td>
                      <strong>{p.name}</strong>
                      {p.description && (
                        <div style={{ fontSize: 12, color: '#64748b', fontWeight: 400 }}>
                          {p.description}
                        </div>
                      )}
                    </td>
                    <td>{formatCurrency(p.min_amount)}</td>
                    <td>{p.max_amount > 0 ? formatCurrency(p.max_amount) : 'Unlimited'}</td>
                    <td>{p.interest_rate}%</td>
                    <td>
                      {p.min_duration && p.min_duration !== p.max_duration
                        ? t('products.periodRange', { min: p.min_duration, max: p.max_duration })
                        : t('products.monthsAbbr', { n: p.max_duration })}
                    </td>
                    <td>{p.repayment_frequency}</td>
                    <td><StatusBadge status={p.status} /></td>
                    {canManage && (
                      <td>
                        <button className="admin-btn-ghost" onClick={() => openEdit(p)}>
                          {t('products.edit')}
                        </button>
                        <button className="admin-btn-ghost" onClick={() => toggleStatus(p)}>
                          {p.status === 'active' ? t('products.deactivate') : t('products.activate')}
                        </button>
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {editing && (
        <div
          className="admin-modal-overlay"
          onClick={() => {
            setEditing(false)
            setForm(emptyProduct)
          }}
        >
          <div className="admin-modal admin-modal-lg" onClick={(e) => e.stopPropagation()}>
            <div className="admin-modal-head">
              <h2>{t(form.id ? 'products.editTitle' : 'products.newTitle')}</h2>
              <button
                className="admin-modal-close"
                onClick={() => {
                  setEditing(false)
                  setForm(emptyProduct)
                }}
              >
                ✕
              </button>
            </div>
            <div className="admin-modal-body">
              {error && <div className="admin-alert admin-alert-error">{error}</div>}
              <div className="admin-form-grid">
                <div className="admin-form-group" style={{ gridColumn: '1 / -1' }}>
                  <label>{t('products.name')}</label>
                  <input
                    className="admin-input"
                    value={form.name}
                    onChange={(e) => change('name', e.target.value)}
                    placeholder="e.g. Small Business Expansion Loan"
                    required
                  />
                </div>
                <div className="admin-form-group" style={{ gridColumn: '1 / -1' }}>
                  <label>{t('products.description')}</label>
                  <textarea
                    className="admin-textarea"
                    rows="2"
                    value={form.description}
                    onChange={(e) => change('description', e.target.value)}
                    placeholder="Describe the loan purpose and target applicants"
                  />
                </div>
                <div className="admin-form-group">
                  <label>{t('products.minAmountLabel')}</label>
                  <input
                    className="admin-input"
                    inputMode="numeric"
                    value={form.min_amount}
                    onChange={(e) => change('min_amount', e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="e.g. 50000"
                  />
                </div>
                <div className="admin-form-group">
                  <label>{t('products.maxAmountLabel')}</label>
                  <input
                    className="admin-input"
                    inputMode="numeric"
                    value={form.max_amount}
                    onChange={(e) => change('max_amount', e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="e.g. 5000000 (0 for no limit)"
                  />
                </div>
                <div className="admin-form-group">
                  <label>{t('products.interestRateLabel')}</label>
                  <input
                    className="admin-input"
                    inputMode="numeric"
                    value={form.interest_rate}
                    onChange={(e) => change('interest_rate', e.target.value.replace(/[^\d.]/g, ''))}
                    placeholder="e.g. 10.5"
                  />
                </div>
                <div className="admin-form-group">
                  <label>{t('products.frequencyLabel')}</label>
                  <select
                    className="admin-select"
                    value={form.repayment_frequency}
                    onChange={(e) => change('repayment_frequency', e.target.value)}
                  >
                    <option value="Monthly">{t('products.freqMonthly')}</option>
                    <option value="Weekly">{t('products.freqWeekly')}</option>
                    <option value="Bi-Weekly">{t('products.freqBiWeekly')}</option>
                  </select>
                </div>
                <div className="admin-form-group">
                  <label>{t('products.minPeriodLabel')}</label>
                  <input
                    className="admin-input"
                    inputMode="numeric"
                    value={form.min_duration}
                    onChange={(e) => change('min_duration', e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="e.g. 1"
                  />
                </div>
                <div className="admin-form-group">
                  <label>{t('products.maxPeriodLabel')}</label>
                  <input
                    className="admin-input"
                    inputMode="numeric"
                    value={form.max_duration}
                    onChange={(e) => change('max_duration', e.target.value.replace(/[^\d]/g, ''))}
                    placeholder="e.g. 12"
                  />
                </div>
                <div className="admin-form-group" style={{ gridColumn: '1 / -1' }}>
                  <label>{t('products.eligibilityLabel')}</label>
                  <textarea
                    className="admin-textarea"
                    rows="2"
                    value={form.eligibility}
                    onChange={(e) => change('eligibility', e.target.value)}
                    placeholder="e.g. Salaried employees, registered business owners with 6+ months operations"
                  />
                </div>
                <div className="admin-form-group" style={{ gridColumn: '1 / -1' }}>
                  <label>{t('products.documentsLabel')}</label>
                  <textarea
                    className="admin-textarea"
                    rows="2"
                    value={form.required_documents}
                    onChange={(e) => change('required_documents', e.target.value)}
                    placeholder="e.g. National ID copy, 3 months bank statements, proof of income"
                  />
                </div>
                <div className="admin-form-group">
                  <label>{t('ui.status')}</label>
                  <select
                    className="admin-select"
                    value={form.status}
                    onChange={(e) => change('status', e.target.value)}
                  >
                    <option value="active">{t('status.active')}</option>
                    <option value="inactive">{t('status.inactive')}</option>
                  </select>
                </div>
              </div>
            </div>
            <div className="admin-modal-foot">
              <button className="admin-btn" onClick={() => setEditing(false)}>
                {t('ui.cancel')}
              </button>
              <button
                className="admin-btn admin-btn-primary"
                onClick={save}
                disabled={busy || !form.name.trim()}
              >
                {busy ? t('products.saving') : t('products.save')}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}

export default LoanProducts
