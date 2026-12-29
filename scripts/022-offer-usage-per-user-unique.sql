-- Migration: one offer usage row per offer and canonical customer identity.
-- NOT RUN. Apply only after review and approval, and only after the read-only
-- pre-check in scripts/022-offer-usage-per-user-unique-precheck.sql returns no rows.
--
-- Canonical identities:
--   signed-in customer -> users.id
--   guest with email   -> trimmed, lowercased email
--   guest with phone   -> guest-phone:<digits>
-- Anonymous rows have user_id NULL. PostgreSQL treats NULL values as distinct,
-- so anonymous usage can still be recorded and counted toward the total limit.

BEGIN;

ALTER TABLE offer_usage
  ADD CONSTRAINT offer_usage_offer_id_user_id_key UNIQUE (offer_id, user_id);

COMMIT;
