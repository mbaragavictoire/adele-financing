import { useState, useEffect } from 'react'
import { Link } from 'react-router-dom'
import moneyBg from '../assets/money-bg.jpg'
import { useI18n } from '../i18n/index.jsx'
import { apiUrl } from '../admin/api.js'
import '../pages.css'

// Preset configurations for known products providing icons and i18n message keys.
const PRESET_PRODUCTS = [
  {
    key: 'personal',
    matches: ['personal loan', 'personal loans', 'personal'],
    name: 'loanProducts.personal.name',
    icon: '👤',
    purpose: 'loanProducts.personal.purpose',
    eligible: [
      'loanProducts.personal.eligible.salaried',
      'loanProducts.personal.eligible.selfEmployed',
      'loanProducts.personal.eligible.businessOwners',
    ],
    amount: 'loanProducts.personal.amount',
    repayment: 'loanProducts.personal.repayment',
    documents: [
      'loanProducts.personal.documents.nationalId',
      'loanProducts.personal.documents.income',
      'loanProducts.personal.documents.bank',
      'loanProducts.personal.documents.application',
      'loanProducts.personal.documents.collateral',
    ],
    apply: 'loanProducts.personal.apply',
  },
  {
    key: 'sme',
    matches: ['business loan', 'business loans', 'sme', 'sme loan', 'sme & business loans'],
    name: 'loanProducts.sme.name',
    icon: '🏢',
    purpose: 'loanProducts.sme.purpose',
    eligible: [
      'loanProducts.sme.eligible.smes',
      'loanProducts.sme.eligible.entrepreneurs',
      'loanProducts.sme.eligible.registered',
    ],
    amount: 'loanProducts.sme.amount',
    repayment: 'loanProducts.sme.repayment',
    documents: [
      'loanProducts.sme.documents.ownerId',
      'loanProducts.sme.documents.registration',
      'loanProducts.sme.documents.plan',
      'loanProducts.sme.documents.financial',
      'loanProducts.sme.documents.bank',
      'loanProducts.sme.documents.collateral',
    ],
    apply: 'loanProducts.sme.apply',
  },
  {
    key: 'salary',
    matches: ['salary loan', 'salary loans', 'salary'],
    name: 'loanProducts.salary.name',
    icon: '💼',
    purpose: 'loanProducts.salary.purpose',
    eligible: [
      'loanProducts.salary.eligible.regular',
      'loanProducts.salary.eligible.approvedOrgs',
    ],
    amount: 'loanProducts.salary.amount',
    repayment: 'loanProducts.salary.repayment',
    documents: [
      'loanProducts.salary.documents.nationalId',
      'loanProducts.salary.documents.crb',
      'loanProducts.salary.documents.contract',
      'loanProducts.salary.documents.payslips',
      'loanProducts.salary.documents.bank',
      'loanProducts.salary.documents.employer',
    ],
    apply: 'loanProducts.salary.apply',
  },
  {
    key: 'agriculture',
    matches: ['agricultural loan', 'agricultural loans', 'agriculture loan', 'agriculture'],
    name: 'loanProducts.agriculture.name',
    icon: '🌾',
    purpose: 'loanProducts.agriculture.purpose',
    eligible: [
      'loanProducts.agriculture.eligible.farmers',
      'loanProducts.agriculture.eligible.groups',
      'loanProducts.agriculture.eligible.agribusiness',
    ],
    amount: 'loanProducts.agriculture.amount',
    repayment: 'loanProducts.agriculture.repayment',
    documents: [
      'loanProducts.agriculture.documents.nationalId',
      'loanProducts.agriculture.documents.crb',
      'loanProducts.agriculture.documents.farming',
      'loanProducts.agriculture.documents.land',
      'loanProducts.agriculture.documents.plan',
      'loanProducts.agriculture.documents.guarantor',
    ],
    apply: 'loanProducts.agriculture.apply',
  },
  {
    key: 'asset',
    matches: ['asset financing', 'asset financing loan', 'asset loan', 'asset'],
    name: 'loanProducts.asset.name',
    icon: '🚗',
    purpose: 'loanProducts.asset.purpose',
    eligible: [
      'loanProducts.asset.eligible.businesses',
      'loanProducts.asset.eligible.entrepreneurs',
      'loanProducts.asset.eligible.professionals',
    ],
    amount: 'loanProducts.asset.amount',
    repayment: 'loanProducts.asset.repayment',
    documents: [
      'loanProducts.asset.documents.nationalId',
      'loanProducts.asset.documents.crb',
      'loanProducts.asset.documents.income',
      'loanProducts.asset.documents.quotation',
      'loanProducts.asset.documents.assetInfo',
      'loanProducts.asset.documents.collateral',
    ],
    apply: 'loanProducts.asset.apply',
  },
  {
    key: 'workingCapital',
    matches: ['working capital loan', 'working capital loans', 'working capital'],
    name: 'loanProducts.workingCapital.name',
    icon: '💵',
    purpose: 'loanProducts.workingCapital.purpose',
    eligible: [
      'loanProducts.workingCapital.eligible.existing',
      'loanProducts.workingCapital.eligible.traders',
      'loanProducts.workingCapital.eligible.smes',
    ],
    amount: 'loanProducts.workingCapital.amount',
    repayment: 'loanProducts.workingCapital.repayment',
    documents: [
      'loanProducts.workingCapital.documents.registration',
      'loanProducts.workingCapital.documents.records',
      'loanProducts.workingCapital.documents.bank',
      'loanProducts.workingCapital.documents.sales',
      'loanProducts.workingCapital.documents.identification',
    ],
    apply: 'loanProducts.workingCapital.apply',
  },
  {
    key: 'schoolFees',
    matches: ['school fees loan', 'school fees loans', 'education loan', 'school fees'],
    name: 'School Fees Loan',
    icon: '🎓',
    purpose: 'Financing for education fees and school expenses.',
    eligible: ['Parents and guardians with regular income', 'Salaried employees and business owners'],
    amount: '30,000 – 3,000,000 RWF',
    repayment: '1 – 6 months',
    documents: ['National ID', 'School invoice or admission letter', 'Proof of income / Bank statements'],
    apply: 'Submit your online application with school invoice and proof of income.',
  },
  {
    key: 'emergency',
    matches: ['emergency loan', 'emergency loans', 'quick loan', 'emergency'],
    name: 'Emergency Loan',
    icon: '⚡',
    purpose: 'Fast financing for urgent unforeseen personal needs.',
    eligible: ['Existing customers with good credit history', 'Salaried employees with verified income'],
    amount: '20,000 – 1,000,000 RWF',
    repayment: '1 – 3 months',
    documents: ['National ID', 'Proof of income or employment', 'Mobile Money / Bank statements'],
    apply: 'Apply online for rapid emergency review and verification.',
  },
]

const process = [
  'loanProducts.process.step1',
  'loanProducts.process.step2',
  'loanProducts.process.step3',
  'loanProducts.process.step4',
  'loanProducts.process.step5',
  'loanProducts.process.step6',
]

function findPreset(name = '') {
  const norm = name.trim().toLowerCase()
  return PRESET_PRODUCTS.find((p) => p.matches.some((m) => norm.includes(m) || m.includes(norm)))
}

function parseList(text) {
  if (!text) return []
  return text
    .split(/[\r\n]+/)
    .map((s) => s.replace(/^[-*•\d.)\s]+/, '').trim())
    .filter(Boolean)
}

function LoanProducts() {
  const [open, setOpen] = useState(0)
  const [dbProducts, setDbProducts] = useState([])
  const [loading, setLoading] = useState(true)
  const { t } = useI18n()

  useEffect(() => {
    let cancelled = false
    async function fetchProducts() {
      try {
        const res = await fetch(apiUrl('/loan-products/public'))
        const data = await res.json().catch(() => ({}))
        if (!cancelled && Array.isArray(data?.loanProducts) && data.loanProducts.length > 0) {
          setDbProducts(data.loanProducts)
        }
      } catch {
        // Fallback to presets if network fails
      } finally {
        if (!cancelled) setLoading(false)
      }
    }
    fetchProducts()
    return () => {
      cancelled = true
    }
  }, [])

  // If database products exist, use them as single source of truth.
  // Otherwise fallback to preset products.
  const displayProducts = dbProducts.length > 0
    ? dbProducts.map((p) => {
        const preset = findPreset(p.name)
        const eligibleList = p.eligibility ? parseList(p.eligibility) : preset?.eligible || []
        const docList = p.required_documents ? parseList(p.required_documents) : preset?.documents || []

        return {
          id: p.id,
          name: p.name,
          presetNameKey: preset?.name,
          icon: preset?.icon || '💰',
          description: p.description || (preset?.purpose ? t(preset.purpose) : ''),
          min_amount: Number(p.min_amount) || 0,
          max_amount: Number(p.max_amount) || 0,
          min_duration: Number(p.min_duration) || 1,
          max_duration: Number(p.max_duration) || 6,
          interest_rate: Number(p.interest_rate) || 0,
          repayment_frequency: p.repayment_frequency || 'Monthly',
          eligibleList,
          docList,
          applyText: preset?.apply ? t(preset.apply) : t('loanProducts.personal.apply'),
          presetAmountKey: preset?.amount,
          presetRepaymentKey: preset?.repayment,
        }
      })
    : PRESET_PRODUCTS.slice(0, 6).map((p) => ({
        id: null,
        name: p.name,
        presetNameKey: p.name,
        icon: p.icon,
        description: t(p.purpose),
        min_amount: 50000,
        max_amount: 5000000,
        min_duration: 1,
        max_duration: 6,
        interest_rate: 10,
        repayment_frequency: 'Monthly',
        eligibleList: p.eligible,
        docList: p.documents,
        applyText: t(p.apply),
        presetAmountKey: p.amount,
        presetRepaymentKey: p.repayment,
      }))

  return (
    <div
      className="home-bg"
      style={{
        backgroundImage: `linear-gradient(rgba(246, 248, 251, 0.94), rgba(246, 248, 251, 0.94)), url(${moneyBg})`,
        backgroundSize: 'cover',
        backgroundPosition: 'center',
        backgroundRepeat: 'no-repeat',
      }}
    >
      <section className="page-head">
        <div className="container">
          <h1>{t('loanProducts.title')}</h1>
          <p>{t('loanProducts.subtitle')}</p>
        </div>
      </section>

      <section>
        <div className="container">
          {loading && (
            <div style={{ textAlign: 'center', padding: '32px 0', color: 'var(--text-muted)' }}>
              <em>Loading available loan products...</em>
            </div>
          )}

          {displayProducts.map((p, i) => {
            const isOpen = open === i
            const title = p.presetNameKey && p.presetNameKey.startsWith('loanProducts.') ? t(p.presetNameKey) : p.name

            return (
              <div className="product-card" key={p.id || p.name}>
                <button
                  type="button"
                  className="product-header"
                  onClick={() => setOpen(isOpen ? -1 : i)}
                  aria-expanded={isOpen}
                >
                  <span className="product-icon">{p.icon}</span>
                  <span className="product-title">{title}</span>
                  <span className="product-chevron">
                    {isOpen ? 'Close' : t('loanProducts.seeMore')}
                  </span>
                </button>

                {isOpen && (
                  <div className="product-body">
                    {p.description && (
                      <div className="product-section">
                        <h4>{t('loanProducts.purpose')}</h4>
                        <p>{p.description}</p>
                      </div>
                    )}

                    {p.eligibleList.length > 0 && (
                      <div className="product-section">
                        <h4>{t('loanProducts.eligible')}</h4>
                        <ul>
                          {p.eligibleList.map((e, idx) => (
                            <li key={idx}>{typeof e === 'string' && e.startsWith('loanProducts.') ? t(e) : e}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="product-section">
                      <h4>{t('loanProducts.amountLabel')}</h4>
                      <p>
                        <strong>
                          {p.min_amount.toLocaleString()} – {p.max_amount > 0 ? p.max_amount.toLocaleString() : '...'} RWF
                        </strong>
                        {p.presetAmountKey && (
                          <span style={{ display: 'block', fontSize: '0.9em', color: 'var(--text-muted)', marginTop: '4px' }}>
                            {t(p.presetAmountKey)}
                          </span>
                        )}
                      </p>
                    </div>

                    <div className="product-section">
                      <h4>{t('loanProducts.repayment')}</h4>
                      <p>
                        <strong>
                          {p.min_duration} – {p.max_duration} months ({p.repayment_frequency})
                        </strong>
                        {p.interest_rate > 0 && (
                          <span style={{ marginLeft: '12px', color: 'var(--navy)', fontWeight: 600 }}>
                            • Interest: {p.interest_rate}%
                          </span>
                        )}
                        {p.presetRepaymentKey && (
                          <span style={{ display: 'block', fontSize: '0.9em', color: 'var(--text-muted)', marginTop: '4px' }}>
                            {t(p.presetRepaymentKey)}
                          </span>
                        )}
                      </p>
                    </div>

                    {p.docList.length > 0 && (
                      <div className="product-section">
                        <h4>{t('loanProducts.documents')}</h4>
                        <ul>
                          {p.docList.map((d, idx) => (
                            <li key={idx}>{typeof d === 'string' && d.startsWith('loanProducts.') ? t(d) : d}</li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className="product-section">
                      <h4>{t('loanProducts.howToApply')}</h4>
                      <p>{p.applyText}</p>
                    </div>

                    <div style={{ marginTop: '24px' }}>
                      <Link
                        to={p.id ? `/apply?product=${p.id}` : '/apply'}
                        className="btn btn-primary product-cta"
                      >
                        {t('loanProducts.applyCta')}
                      </Link>
                    </div>
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </section>

      <section className="alt-bg">
        <div className="container">
          <div className="section-head">
            <div className="section-label">{t('loanProducts.getStarted')}</div>
            <h2>{t('loanProducts.processTitle')}</h2>
          </div>
          <div className="steps">
            {process.map((s, i) => (
              <div className="step-card" key={i}>
                <div className="step-num">{i + 1}</div>
                <p>{t(s)}</p>
              </div>
            ))}
          </div>
        </div>
      </section>
    </div>
  )
}

export default LoanProducts
