import { sql } from "@/lib/database"
import { withTransaction } from "@/lib/db"
import { IS_COD_ENABLED } from "@/lib/payment-config"
import {
  COUPON_IDENTITY_SQL,
  COUPON_SHARED_USAGE_SQL,
  resolveCouponIdentity,
  type AppliedCoupon,
  type GuestContact,
  type SessionUser,
} from "@/lib/pricing/checkout-total"

/**
 * Records coupon / offer usage on the server when an order is created.
 *
 * - Offer usage stores one canonical identity in offer_usage.user_id:
 *   the users.id primary key for signed-in customers, or the normalized guest
 *   email / guest-phone key.
 * - The offer row is locked and both limits are recounted in the order transaction.
 * - Welcome coupon usage marks the user's welcome_coupons_used row as redeemed.
 * - When the optional offer_usage_orders ledger (see scripts/020-offer-usage-orders.sql)
 *   exists, a (order_id, offer_id) row is inserted; a conflict means this order
 *   was already counted and the increment is skipped.
 */

type QueryFn = (text: string, params?: unknown[]) => Promise<any[]>

export class CouponUsageError extends Error {
  status = 409
  constructor(message: string) {
    super(message)
    this.name = "CouponUsageError"
  }
}

export interface CouponPayment {
  method: unknown
  status: unknown
}

// Only captured online payments and explicitly enabled cash-on-delivery orders consume coupons.
const COUPON_PAYMENT_ALLOWLIST: Readonly<Record<string, (status: unknown) => boolean>> = {
  upi: (status) => status === "paid",
  cod: () => IS_COD_ENABLED,
}

export function shouldRecordCouponUsage(payment: CouponPayment | null | undefined): boolean {
  if (!payment || typeof payment.method !== "string") return false
  if (!Object.prototype.hasOwnProperty.call(COUPON_PAYMENT_ALLOWLIST, payment.method)) return false
  return COUPON_PAYMENT_ALLOWLIST[payment.method](payment.status)
}

function templateToQuery(strings: TemplateStringsArray, values: unknown[]) {
  let text = ""
  for (let i = 0; i < strings.length; i++) {
    text += strings[i]
    if (i < values.length) text += "$" + (i + 1)
  }
  return { text, params: values }
}

async function ledgerAvailable(q: QueryFn): Promise<boolean> {
  const rows = await q("SELECT to_regclass('public.offer_usage_orders') IS NOT NULL AS present")
  return rows[0]?.present === true
}

async function claimLedgerRow(q: QueryFn, orderId: number, kind: string, refId: number): Promise<boolean> {
  const rows = await q(
    `INSERT INTO offer_usage_orders (order_id, coupon_kind, coupon_ref_id)
     VALUES ($1, $2, $3)
     ON CONFLICT (order_id, coupon_kind, coupon_ref_id) DO NOTHING
     RETURNING order_id`,
    [orderId, kind, refId]
  )
  return rows.length > 0
}

function limitValue(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null
  const n = parseInt(String(v))
  return n ? n : null
}

export async function recordCouponUsage(
  q: QueryFn,
  orderId: number,
  coupon: AppliedCoupon | null,
  user: SessionUser | null,
  guest?: GuestContact | null,
  payment?: CouponPayment | null
): Promise<void> {
  if (!coupon || !shouldRecordCouponUsage(payment)) return

  const identity = await resolveCouponIdentity(q, user, guest)
  if (user && identity.internalUserId === null) {
    throw new CouponUsageError("Coupon is not valid for this account")
  }

  if (coupon.kind === "offer" && coupon.offerId !== null) {
    const offers = await q(
      "SELECT id, usage_limit_per_user, total_usage_limit FROM offers WHERE id = $1 FOR UPDATE",
      [coupon.offerId]
    )
    if (offers.length === 0) throw new CouponUsageError("Coupon is no longer available")

    const useLedger = await ledgerAvailable(q)
    if (useLedger && !(await claimLedgerRow(q, orderId, "offer", coupon.offerId))) return

    const counts = await q(
      `SELECT
         COALESCE(SUM(usage_count), 0) AS total_usage,
         COALESCE(SUM(usage_count) FILTER (WHERE ` + COUPON_SHARED_USAGE_SQL + `), 0) AS user_usage
       FROM offer_usage
       WHERE offer_id = $1`,
      [coupon.offerId, identity.key, identity.email]
    )
    const perUser = limitValue(offers[0].usage_limit_per_user)
    const total = limitValue(offers[0].total_usage_limit)
    if (
      (perUser !== null && identity.key !== null && Number(counts[0]?.user_usage ?? 0) >= perUser) ||
      (total !== null && Number(counts[0]?.total_usage ?? 0) >= total)
    ) {
      throw new CouponUsageError("Coupon usage limit reached")
    }

    let existing: any[] = []
    if (identity.key !== null) {
      existing = await q(
        `SELECT id FROM offer_usage
          WHERE offer_id = $1 AND ` + COUPON_IDENTITY_SQL + ` = $2
          ORDER BY id LIMIT 1 FOR UPDATE`,
        [coupon.offerId, identity.key]
      )
    }
    if (existing.length > 0) {
      await q(
        "UPDATE offer_usage SET usage_count = COALESCE(usage_count, 0) + 1, order_id = $2, user_id = $3 WHERE id = $1",
        [existing[0].id, String(orderId), identity.key]
      )
    } else {
      // An anonymous row has no identity and counts only toward the total.
      await q(
        `INSERT INTO offer_usage (offer_id, user_id, user_email, order_id, usage_count, created_at)
         VALUES ($1, $2, $3, $4, 1, NOW())`,
        [coupon.offerId, identity.key, identity.email, String(orderId)]
      )
    }
    return
  }

  if (coupon.kind === "welcome" && coupon.welcomeCouponId != null) {
    const internalUserId = identity.internalUserId
    if (!user || internalUserId === null) {
      throw new CouponUsageError("Coupon is not valid for this account")
    }
    await q("SELECT pg_advisory_xact_lock($1::integer, $2::integer)", [17017, internalUserId])
    const useLedger = await ledgerAvailable(q)
    if (useLedger && !(await claimLedgerRow(q, orderId, "welcome", coupon.welcomeCouponId))) return

    const claimed = await q(
      `INSERT INTO welcome_coupons_used (user_id, welcome_coupon_id, is_redeemed, redeemed_at, assigned_at)
       VALUES ($1, $2, TRUE, NOW(), NOW())
       ON CONFLICT (user_id, welcome_coupon_id)
       DO UPDATE SET is_redeemed = TRUE, redeemed_at = NOW()
       WHERE welcome_coupons_used.is_redeemed = FALSE
       RETURNING id`,
      [internalUserId, coupon.welcomeCouponId]
    )
    if (claimed.length === 0) throw new CouponUsageError("Coupon has already been used")
  }
}

/**
 * Run the order insert, item inserts and usage recording in one transaction.
 */
export async function writeOrderWithUsage<T>(
  work: (q: QueryFn, tag: (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>) => Promise<T>
): Promise<T> {
  return withTransaction(async (client) => {
    const q: QueryFn = async (text, params = []) => (await client.query(text, params)).rows
    const tag = (strings: TemplateStringsArray, ...values: unknown[]) => {
      const { text, params } = templateToQuery(strings, values)
      return q(text, params)
    }
    return work(q, tag)
  })
}

export { sql as poolSql }
