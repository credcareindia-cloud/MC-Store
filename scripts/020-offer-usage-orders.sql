-- Migration: optional ledger that records coupon / offer usage once per order.
-- NOT RUN. Apply only after review and approval.
--
-- The application checks whether this table exists. Without it, usage is still
-- recorded during order creation inside the order transaction, but the extra
-- (order_id, coupon) uniqueness guard is not applied.

CREATE TABLE IF NOT EXISTS offer_usage_orders (
  order_id INTEGER NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  coupon_kind VARCHAR(20) NOT NULL,
  coupon_ref_id INTEGER NOT NULL,
  created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (order_id, coupon_kind, coupon_ref_id)
);

CREATE INDEX IF NOT EXISTS idx_offer_usage_orders_coupon
  ON offer_usage_orders (coupon_kind, coupon_ref_id);
