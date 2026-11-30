-- =============================================================================
-- ADELE LMS: Online Loan Applications & Private Document Storage
-- Migration: 004_online_loan_applications.sql
-- Schema:    adele_private
-- =============================================================================
--
-- PURPOSE
-- -------
-- 1. Add idempotency_key to adele_private.loan_applications to prevent
--    duplicate submissions across retries or concurrent requests.
-- 2. Add storage_backend and file_data (BYTEA) to
--    adele_private.application_documents so PDFs uploaded through Cloudflare
--    Workers are stored in persistent private database storage (or R2 if
--    configured) rather than ephemeral Worker memory/disk.
-- 3. Grant only the minimum privileges required for adele_railway to accept
--    public loan applications, store private documents, and let authorized
--    staff review them. Financial write tables remain strictly read-only.
--
-- DO NOT EXECUTE IN PRODUCTION UNTIL APPROVED BY SUPER ADMINISTRATOR.
-- =============================================================================

-- 1. Idempotency key for duplicate submission prevention
ALTER TABLE adele_private.loan_applications
  ADD COLUMN IF NOT EXISTS idempotency_key VARCHAR(64);

CREATE UNIQUE INDEX IF NOT EXISTS idx_loan_applications_idempotency
  ON adele_private.loan_applications (idempotency_key)
  WHERE idempotency_key IS NOT NULL;

-- 2. Persistent private document storage metadata & BYTEA column
ALTER TABLE adele_private.application_documents
  ADD COLUMN IF NOT EXISTS storage_backend VARCHAR(20) NOT NULL DEFAULT 'local';

ALTER TABLE adele_private.application_documents
  ADD COLUMN IF NOT EXISTS file_data BYTEA;

-- 3. Enable public applications in settings (financial operations stay disabled)
INSERT INTO adele_private.settings ("key", value)
VALUES ('public_applications_enabled', 'true')
ON CONFLICT ("key") DO UPDATE SET value = 'true';

-- 4. Minimum-privilege grants for adele_railway (adele_private schema)
GRANT USAGE ON SCHEMA adele_private TO adele_railway;

GRANT SELECT, INSERT, UPDATE
  ON TABLE adele_private.loan_applications
  TO adele_railway;

GRANT SELECT, INSERT
  ON TABLE adele_private.application_documents
  TO adele_railway;

GRANT SELECT, INSERT, UPDATE
  ON TABLE adele_private.customers
  TO adele_railway;

GRANT SELECT
  ON TABLE adele_private.loan_products
  TO adele_railway;

GRANT SELECT
  ON TABLE adele_private.users
  TO adele_railway;

GRANT SELECT
  ON TABLE adele_private.settings
  TO adele_railway;

GRANT SELECT, INSERT
  ON TABLE adele_private.audit_logs
  TO adele_railway;

GRANT USAGE, SELECT
  ON SEQUENCE adele_private.loan_applications_id_seq
  TO adele_railway;

GRANT USAGE, SELECT
  ON SEQUENCE adele_private.application_documents_id_seq
  TO adele_railway;

GRANT USAGE, SELECT
  ON SEQUENCE adele_private.customers_id_seq
  TO adele_railway;

GRANT USAGE, SELECT
  ON SEQUENCE adele_private.audit_logs_id_seq
  TO adele_railway;
