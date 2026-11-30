-- =============================================================================
-- ADELE LMS: Loan Products Management & Dynamic Public Integration
-- Migration: 005_loan_products_management.sql
-- Schema:    adele_private
-- =============================================================================
--
-- PURPOSE
-- -------
-- 1. Ensure adele_private.loan_products supports complete administrative configuration
--    (minimum & maximum repayment duration, eligibility criteria, required documents).
-- 2. Preserve all existing loan products and historical records without automatic seeds.
--    The Super Admin creates and configures actual loan products directly from the admin dashboard.
-- 3. Grant minimum required privileges (SELECT, INSERT, UPDATE on table, and USAGE, SELECT
--    strictly on loan_products_id_seq) to adele_railway so authorized administrators can
--    create, edit, activate, and deactivate loan products.
--    DELETE privileges are intentionally withheld to prevent permanent data loss.
--
-- EXECUTE IN SUPABASE SQL EDITOR (connected as postgres / service_role).
-- =============================================================================

-- 1. Add non-destructive configuration columns if they do not exist
ALTER TABLE adele_private.loan_products
  ADD COLUMN IF NOT EXISTS min_duration INT NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS eligibility TEXT,
  ADD COLUMN IF NOT EXISTS required_documents TEXT;

-- 2. Minimum required privileges for adele_railway (SELECT, INSERT, UPDATE only - strictly NO DELETE)
GRANT USAGE ON SCHEMA adele_private TO adele_railway;

GRANT SELECT, INSERT, UPDATE
  ON TABLE adele_private.loan_products
  TO adele_railway;

-- 3. Sequence permissions strictly limited to loan_products_id_seq
GRANT USAGE, SELECT
  ON SEQUENCE adele_private.loan_products_id_seq
  TO adele_railway;
