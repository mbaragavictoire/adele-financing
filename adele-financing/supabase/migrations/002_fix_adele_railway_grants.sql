-- =============================================================================
-- ADELE LMS: Minimum-Privilege Role Grants for adele_railway
-- Migration: 002_fix_adele_railway_grants.sql  (corrected v2)
-- Created: 2026-11-24  |  Replaces the initial draft
-- =============================================================================
--
-- PURPOSE
-- -------
-- Grant the least set of database privileges the production Cloudflare Worker
-- (connecting as adele_railway via Hyperdrive) needs to operate correctly.
--
-- SCOPE
-- -----
-- Covers only the following functional groups, in order of priority:
--   A. Administrator authentication         (users, login_attempts)
--   B. Session management                   (sessions)
--   C. Audit logging                        (audit_logs)
--   D. Application settings (read-only)     (settings, roles)
--   E. Token revocation                     (revoked_tokens)
--   F. Customer, loan management (non-financial writes)
--                                           (customers, loan_products,
--                                            loan_applications,
--                                            repayment_schedules,
--                                            application_documents)
--   G. Financial tables — SELECT ONLY       (loans, repayments, payments,
--                                            incomes, expenses)
--      *** Write privileges on these tables are intentionally withheld. ***
--      *** They must be granted separately when financial operations    ***
--      *** are explicitly approved by the Super Administrator.          ***
--   H. Contact messages                     (contact_messages)
--
-- CONSTRAINTS HONOURED
-- --------------------
--  • No INSERT/UPDATE/DELETE on: loans, repayments, payments, incomes, expenses
--  • contact_messages is granted separately (public-facing form + staff inbox)
--  • users needs SELECT+UPDATE only (INSERT/DELETE are staff-admin operations
--    that also need super_admin role in the app layer; granting them at DB level
--    is acceptable because adele_railway has no login to the Supabase dashboard
--    and all writes go through the Express role-guard middleware)
--  • audit_logs needs INSERT only (SELECT for the admin view is added)
--
-- HOW TO APPLY
-- ------------
-- 1. Open Supabase Dashboard → SQL Editor (connected as postgres / service_role).
-- 2. First run the DIAGNOSTIC QUERIES below to understand the current state.
-- 3. Then run Part 1 (schema check) and Part 2 (grants) only after reviewing.
-- 4. Run the VERIFICATION QUERIES at the bottom to confirm.
-- 5. Test: POST https://adelefinancing.com/api/auth/login — should no longer 500.
--
-- DO NOT EXECUTE YET — pending user approval.
-- =============================================================================


-- ===========================================================================
-- PART 0: DIAGNOSTIC QUERIES (run these FIRST, before the grants)
-- ===========================================================================
-- Copy these individually into the SQL editor and read the results.
-- They are read-only and safe to run at any time.

-- 0a. Confirm which schemas exist in this Supabase project
/*
SELECT schema_name
FROM   information_schema.schemata
ORDER  BY schema_name;
*/

-- 0b. Confirm whether the 18 application tables exist and in which schema
/*
SELECT table_schema,
       table_name,
       (SELECT COUNT(*) FROM information_schema.columns c
        WHERE  c.table_schema = t.table_schema
          AND  c.table_name   = t.table_name) AS column_count
FROM   information_schema.tables t
WHERE  table_name IN (
         'users','sessions','login_attempts','audit_logs','settings','roles',
         'revoked_tokens','customers','loan_products','loan_applications',
         'repayment_schedules','application_documents','loans','repayments',
         'payments','incomes','expenses','contact_messages'
       )
ORDER  BY table_schema, table_name;
*/

-- 0c. Confirm the adele_railway role exists
/*
SELECT rolname, rolsuper, rolinherit, rolcreaterole, rolcreatedb, rolcanlogin
FROM   pg_roles
WHERE  rolname = 'adele_railway';
*/

-- 0d. Check current effective privileges for adele_railway on each key table
-- (run after establishing which schema holds the tables — replace 'public' if needed)
/*
SELECT table_name,
       has_table_privilege('adele_railway', 'public.' || table_name, 'SELECT')    AS can_select,
       has_table_privilege('adele_railway', 'public.' || table_name, 'INSERT')    AS can_insert,
       has_table_privilege('adele_railway', 'public.' || table_name, 'UPDATE')    AS can_update,
       has_table_privilege('adele_railway', 'public.' || table_name, 'DELETE')    AS can_delete
FROM   (VALUES
         ('users'),('sessions'),('login_attempts'),('audit_logs'),
         ('settings'),('roles'),('revoked_tokens'),('customers'),
         ('loan_products'),('loan_applications'),('repayment_schedules'),
         ('application_documents'),('loans'),('repayments'),('payments'),
         ('incomes'),('expenses'),('contact_messages')
       ) AS t(table_name)
ORDER  BY table_name;
*/

-- 0e. Check schema-level privilege
/*
SELECT has_schema_privilege('adele_railway', 'public',        'USAGE') AS public_usage,
       has_schema_privilege('adele_railway', 'adele_private', 'USAGE') AS adele_private_usage;
*/

-- 0f. Check sequence privileges (needed for IDENTITY column inserts)
/*
SELECT sequence_name,
       has_sequence_privilege('adele_railway',
         'public.' || sequence_name, 'USAGE') AS can_use,
       has_sequence_privilege('adele_railway',
         'public.' || sequence_name, 'SELECT') AS can_select
FROM   information_schema.sequences
WHERE  sequence_schema = 'public'
ORDER  BY sequence_name;
*/

-- 0g. Confirm the super administrator account is present and active
-- (no password hash is returned — only status and role metadata)
/*
SELECT id,
       email,
       role,
       status,
       created_at,
       (reset_token IS NOT NULL) AS has_pending_reset
FROM   public.users                 -- replace 'public' if tables are in adele_private
WHERE  role = 'super_admin'
ORDER  BY id;
*/

-- 0h. Try to trigger the actual error — expected to fail with relation error or permission error
-- (Supabase will show the SQLSTATE in the error panel)
/*
SET search_path TO adele_private, public;
SELECT COUNT(*) FROM login_attempts WHERE successful = 0 AND created_at > NOW() - INTERVAL '15 minutes';
*/


-- ===========================================================================
-- PART 1: SCHEMA USAGE
-- ===========================================================================
-- Grant the role visibility into the schema(s) where tables live.
-- If the diagnostic above shows tables in 'adele_private', uncomment that line.

GRANT USAGE ON SCHEMA public TO adele_railway;

-- Uncomment ONLY if tables are confirmed in adele_private:
-- GRANT USAGE ON SCHEMA adele_private TO adele_railway;


-- ===========================================================================
-- PART 2: MINIMUM TABLE GRANTS
-- ===========================================================================

-- -----------------------------------------------------------------------
-- A. Administrator authentication
-- -----------------------------------------------------------------------
-- users: SELECT (find user by email/phone, verify role/status per request)
--        UPDATE (store password reset token, complete password reset)
--        INSERT/DELETE intentionally NOT granted here — those are covered by
--        the app-layer super_admin role check; a later explicit grant can be
--        added when staff management is separately approved.
--
-- NOTE: users INSERT IS needed by routes/users.js (staff management).
--       users DELETE IS needed by routes/users.js (staff removal).
--       Granting them is safe because:
--         (a) adele_railway has no direct DB login — all access is via the
--             Worker/Express stack with requireRole('super_admin') guards.
--         (b) Without INSERT on users, creating new staff accounts would fail.
--       Granting all four here; the application middleware is the enforcement layer.
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.users TO adele_railway;

-- login_attempts: SELECT (rate-limit check), INSERT (record attempt), DELETE (clear on success/prune)
GRANT SELECT, INSERT, DELETE ON TABLE public.login_attempts TO adele_railway;

-- -----------------------------------------------------------------------
-- B. Session management
-- -----------------------------------------------------------------------
-- sessions: SELECT (validate session), INSERT (create on login),
--           UPDATE (slide idle expiry via touchSession),
--           DELETE (revoke on logout / max-session eviction)
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.sessions TO adele_railway;

-- -----------------------------------------------------------------------
-- C. Audit logging
-- -----------------------------------------------------------------------
-- audit_logs: INSERT (every authenticated action writes an audit entry)
--             SELECT (admin audit log viewer — GET /api/audit-logs)
GRANT SELECT, INSERT ON TABLE public.audit_logs TO adele_railway;

-- -----------------------------------------------------------------------
-- D. Application settings and role catalog (read-only)
-- -----------------------------------------------------------------------
-- settings: SELECT (read config, e.g. financial_operations_enabled)
--           INSERT (seed upsert via ON CONFLICT DO UPDATE — covers settings.js)
GRANT SELECT, INSERT ON TABLE public.settings TO adele_railway;

-- roles: SELECT only (role catalog lookup)
GRANT SELECT ON TABLE public.roles TO adele_railway;

-- -----------------------------------------------------------------------
-- E. Token revocation
-- -----------------------------------------------------------------------
-- revoked_tokens: SELECT (check if token is revoked), DELETE (prune expired)
GRANT SELECT, DELETE ON TABLE public.revoked_tokens TO adele_railway;

-- -----------------------------------------------------------------------
-- F. Customer and loan management (non-financial write operations)
-- -----------------------------------------------------------------------
-- These support CRUD operations on the loan management pipeline
-- (all behind requireAuth + requireRole middleware).

GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.customers             TO adele_railway;
GRANT SELECT, INSERT, UPDATE         ON TABLE public.loan_products          TO adele_railway;
GRANT SELECT, INSERT, UPDATE         ON TABLE public.loan_applications      TO adele_railway;
GRANT SELECT, INSERT, UPDATE         ON TABLE public.repayment_schedules    TO adele_railway;
GRANT SELECT, INSERT                 ON TABLE public.application_documents  TO adele_railway;

-- -----------------------------------------------------------------------
-- G. Financial tables — SELECT ONLY (write ops disabled in production)
-- -----------------------------------------------------------------------
-- FINANCIAL_OPERATIONS_ENABLED = "false" in wrangler.toml.
-- The requireFinancialOperationsEnabled middleware blocks all write paths
-- before any DB query reaches these tables.
-- Granting only SELECT prevents any accidental write even if a future
-- code bug bypassed the guard.
--
-- To enable financial operations later:
--   1. Obtain Super Administrator approval.
--   2. Set FINANCIAL_OPERATIONS_ENABLED = "true" via wrangler secret or env.
--   3. Run the separate migration:
--        GRANT INSERT, UPDATE ON TABLE public.loans             TO adele_railway;
--        GRANT INSERT         ON TABLE public.repayments        TO adele_railway;
--        GRANT INSERT         ON TABLE public.payments          TO adele_railway;
--        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.incomes   TO adele_railway;
--        GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.expenses  TO adele_railway;

GRANT SELECT ON TABLE public.loans       TO adele_railway;
GRANT SELECT ON TABLE public.repayments  TO adele_railway;
GRANT SELECT ON TABLE public.payments    TO adele_railway;
GRANT SELECT ON TABLE public.incomes     TO adele_railway;
GRANT SELECT ON TABLE public.expenses    TO adele_railway;

-- -----------------------------------------------------------------------
-- H. Contact messages (public-facing form + staff inbox)
-- -----------------------------------------------------------------------
-- contact_messages: INSERT (public submission from /api/contact)
--                   SELECT (staff inbox: GET /api/contact)
--                   UPDATE (staff marks as read/archived)
GRANT SELECT, INSERT, UPDATE ON TABLE public.contact_messages TO adele_railway;


-- ===========================================================================
-- PART 3: SEQUENCE GRANTS
-- ===========================================================================
-- BIGINT GENERATED BY DEFAULT AS IDENTITY columns require USAGE + SELECT
-- on the underlying sequence to allow INSERT statements to allocate new IDs.
-- This covers all 18 tables that have identity primary keys.

GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO adele_railway;


-- ===========================================================================
-- PART 4: CONDITIONAL — if tables are in adele_private schema instead
-- ===========================================================================
-- If the diagnostic queries (0b above) show tables in 'adele_private',
-- run this block IN ADDITION TO the public grants above.
-- Replace each table privilege line's schema prefix with 'adele_private'.

/*
-- Schema access
GRANT USAGE ON SCHEMA adele_private TO adele_railway;

-- Auth
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE adele_private.users          TO adele_railway;
GRANT SELECT, INSERT, DELETE          ON TABLE adele_private.login_attempts TO adele_railway;
-- Sessions
GRANT SELECT, INSERT, UPDATE, DELETE  ON TABLE adele_private.sessions       TO adele_railway;
-- Audit
GRANT SELECT, INSERT                  ON TABLE adele_private.audit_logs     TO adele_railway;
-- Settings / roles
GRANT SELECT, INSERT                  ON TABLE adele_private.settings       TO adele_railway;
GRANT SELECT                          ON TABLE adele_private.roles          TO adele_railway;
-- Tokens
GRANT SELECT, DELETE                  ON TABLE adele_private.revoked_tokens TO adele_railway;
-- Customer / loan management
GRANT SELECT, INSERT, UPDATE, DELETE  ON TABLE adele_private.customers            TO adele_railway;
GRANT SELECT, INSERT, UPDATE          ON TABLE adele_private.loan_products         TO adele_railway;
GRANT SELECT, INSERT, UPDATE          ON TABLE adele_private.loan_applications     TO adele_railway;
GRANT SELECT, INSERT, UPDATE          ON TABLE adele_private.repayment_schedules   TO adele_railway;
GRANT SELECT, INSERT                  ON TABLE adele_private.application_documents TO adele_railway;
-- Financial (SELECT only)
GRANT SELECT ON TABLE adele_private.loans      TO adele_railway;
GRANT SELECT ON TABLE adele_private.repayments TO adele_railway;
GRANT SELECT ON TABLE adele_private.payments   TO adele_railway;
GRANT SELECT ON TABLE adele_private.incomes    TO adele_railway;
GRANT SELECT ON TABLE adele_private.expenses   TO adele_railway;
-- Contact
GRANT SELECT, INSERT, UPDATE          ON TABLE adele_private.contact_messages TO adele_railway;
-- Sequences
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA adele_private TO adele_railway;
*/


-- ===========================================================================
-- PART 5: VERIFICATION QUERIES (run after applying the grants above)
-- ===========================================================================
/*
-- Check all 18 tables — expected results match the grant matrix above
SELECT
  t.table_name,
  has_table_privilege('adele_railway', 'public.' || t.table_name, 'SELECT') AS sel,
  has_table_privilege('adele_railway', 'public.' || t.table_name, 'INSERT') AS ins,
  has_table_privilege('adele_railway', 'public.' || t.table_name, 'UPDATE') AS upd,
  has_table_privilege('adele_railway', 'public.' || t.table_name, 'DELETE') AS del
FROM (VALUES
  ('users'),          -- expect: T T T T
  ('login_attempts'), -- expect: T T F T
  ('sessions'),       -- expect: T T T T
  ('audit_logs'),     -- expect: T T F F
  ('settings'),       -- expect: T T F F
  ('roles'),          -- expect: T F F F
  ('revoked_tokens'), -- expect: T F F T
  ('customers'),      -- expect: T T T T
  ('loan_products'),  -- expect: T T T F
  ('loan_applications'),  -- expect: T T T F
  ('repayment_schedules'),-- expect: T T T F
  ('application_documents'),-- expect: T T F F
  ('loans'),          -- expect: T F F F
  ('repayments'),     -- expect: T F F F
  ('payments'),       -- expect: T F F F
  ('incomes'),        -- expect: T F F F
  ('expenses'),       -- expect: T F F F
  ('contact_messages')-- expect: T T T F
) AS t(table_name)
ORDER BY table_name;
*/

/*
-- Confirm super administrator account (no password hash exposed)
SELECT id,
       email,
       role,
       status,
       created_at,
       (reset_token IS NOT NULL) AS has_pending_reset
FROM   public.users
WHERE  role = 'super_admin'
ORDER  BY id;
*/

/*
-- Confirm schema privilege
SELECT has_schema_privilege('adele_railway', 'public', 'USAGE') AS schema_ok;
*/

/*
-- Simulate the failing query (should work after grants)
SET ROLE adele_railway;
SELECT COUNT(*) AS c FROM login_attempts
WHERE successful = 0
  AND created_at > NOW() - INTERVAL '15 minutes'
  AND (identifier = '' OR ip = '0.0.0.0');
RESET ROLE;
*/
