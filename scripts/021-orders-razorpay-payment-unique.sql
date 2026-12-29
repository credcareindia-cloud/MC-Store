-- Migration: prevent one Razorpay payment from being recorded on more than one order.
-- NOT RUN. Apply only after review and approval, and only after the read-only
-- pre-check in scripts/021-orders-razorpay-payment-precheck.sql returns no rows.
--
-- Creates a partial unique index on orders(razorpay_payment_id) for non-null values.
--
-- CREATE UNIQUE INDEX CONCURRENTLY is used because the orders table is written by
-- live checkout traffic. A plain CREATE UNIQUE INDEX takes a lock that blocks
-- writes for the duration of the build; CONCURRENTLY builds without blocking
-- writes. CONCURRENTLY cannot run inside a transaction block, so run this
-- statement on its own (for example in the Neon SQL editor, not wrapped in
-- BEGIN/COMMIT). If the build fails, for example because duplicates exist, the
-- index is left INVALID and must be dropped before retrying:
--   DROP INDEX CONCURRENTLY IF EXISTS orders_razorpay_payment_id_uidx;
--
-- After creating the index, check that it is valid:
--   SELECT indisvalid FROM pg_index WHERE indexrelid = 'orders_razorpay_payment_id_uidx'::regclass;
-- If the result is false, run the DROP INDEX statement above, then re-run this
-- file and check again. See docs/runbooks/021-orders-razorpay-payment-unique.md.
--
-- The application maps a unique violation (SQLSTATE 23505) on this index to
-- HTTP 409, so two concurrent requests carrying the same payment id cannot both
-- create a paid order once the index exists.

CREATE UNIQUE INDEX CONCURRENTLY IF NOT EXISTS orders_razorpay_payment_id_uidx
  ON orders (razorpay_payment_id)
  WHERE razorpay_payment_id IS NOT NULL;
