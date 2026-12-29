-- Read-only pre-check for scripts/021-orders-razorpay-payment-unique.sql.
-- Contains SELECT statements only. Run before creating the unique index.
-- Every query should return no rows. Any rows must be reviewed before the index
-- is created, because duplicates would make the unique index build fail, and
-- because legacy rows may hold the payment id only in payment_id.

-- 1. Duplicate values within orders.razorpay_payment_id.
SELECT razorpay_payment_id, COUNT(*) AS row_count, ARRAY_AGG(id ORDER BY id) AS order_ids
FROM orders
WHERE razorpay_payment_id IS NOT NULL AND razorpay_payment_id <> ''
GROUP BY razorpay_payment_id
HAVING COUNT(*) > 1
ORDER BY row_count DESC;

-- 2. Duplicate values within orders.payment_id that look like Razorpay payment ids.
SELECT payment_id, COUNT(*) AS row_count, ARRAY_AGG(id ORDER BY id) AS order_ids
FROM orders
WHERE payment_id LIKE 'pay\_%'
GROUP BY payment_id
HAVING COUNT(*) > 1
ORDER BY row_count DESC;

-- 3. A payment id stored in payment_id on one row and in razorpay_payment_id on another row.
SELECT a.id AS payment_id_order, b.id AS razorpay_payment_id_order, a.payment_id AS payment_ref
FROM orders a
JOIN orders b
  ON b.razorpay_payment_id = a.payment_id
 AND b.id <> a.id
WHERE a.payment_id LIKE 'pay\_%'
ORDER BY a.id, b.id;

-- 4. A payment id stored only in payment_id (legacy rows) that appears on more than one row,
--    counting both columns together.
SELECT ref AS payment_ref, COUNT(DISTINCT id) AS row_count, ARRAY_AGG(DISTINCT id ORDER BY id) AS order_ids
FROM (
  SELECT id, razorpay_payment_id AS ref FROM orders WHERE razorpay_payment_id LIKE 'pay\_%'
  UNION ALL
  SELECT id, payment_id AS ref FROM orders WHERE payment_id LIKE 'pay\_%'
) refs
GROUP BY ref
HAVING COUNT(DISTINCT id) > 1
ORDER BY row_count DESC;

-- 5. Rows that hold a Razorpay payment id only in payment_id. These are not covered by
--    the partial unique index, so the application also checks payment_id for reuse.
SELECT id, payment_id, payment_status, created_at
FROM orders
WHERE payment_id LIKE 'pay\_%'
  AND (razorpay_payment_id IS NULL OR razorpay_payment_id = '')
ORDER BY id;
