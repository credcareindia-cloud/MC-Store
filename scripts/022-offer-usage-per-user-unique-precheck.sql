-- Read-only pre-check for scripts/022-offer-usage-per-user-unique.sql.
-- Contains SELECT statements only. Run before adding the unique constraint.
-- Every query should return no rows before the constraint is added.

-- 1. Multiple usage rows for the same offer and stored user identity.
SELECT offer_id,
       user_id,
       COUNT(*) AS row_count,
       SUM(COALESCE(usage_count, 0)) AS total_usage,
       ARRAY_AGG(id ORDER BY id) AS usage_ids
FROM offer_usage
WHERE user_id IS NOT NULL
GROUP BY offer_id, user_id
HAVING COUNT(*) > 1
ORDER BY offer_id, user_id;

-- 2. Legacy rows without user_id that do have an email.
--    Review and assign the normalized email to user_id before adding the constraint.
SELECT id, offer_id, user_email, usage_count
FROM offer_usage
WHERE user_id IS NULL
  AND user_email IS NOT NULL
  AND BTRIM(user_email) <> ''
ORDER BY offer_id, id;

-- 3. Duplicates when stored identities and legacy email-only rows are combined.
SELECT offer_id,
       COALESCE(user_id, LOWER(BTRIM(user_email))) AS canonical_identity,
       COUNT(*) AS row_count,
       SUM(COALESCE(usage_count, 0)) AS total_usage,
       ARRAY_AGG(id ORDER BY id) AS usage_ids
FROM offer_usage
WHERE NULLIF(COALESCE(user_id, LOWER(BTRIM(user_email))), '') IS NOT NULL
GROUP BY offer_id, COALESCE(user_id, LOWER(BTRIM(user_email)))
HAVING COUNT(*) > 1
ORDER BY offer_id, canonical_identity;

-- Rows with neither user_id nor user_email are anonymous usage.
-- They count toward total usage and are allowed to remain separate.
