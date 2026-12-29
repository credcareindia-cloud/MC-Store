import { sql } from "@/lib/database"
import { withTransaction } from "@/lib/db"
import { normalizeGuestEmail, normalizeGuestPhone, type AppliedCoupon, type GuestContact, type SessionUser } from "@/lib/pricing/checkout-total"

/**
 * Records coupon / offer usage on the server when an order is created.
 *
 * - Offer usage keeps the existing offer_usage shape: one row per (offer, user email)
 *   whose usage_count is incremented, matching how the per-user limit is checked.
 * - Welcome coupon usage marks the user's welcome_coupons_used row as redeemed.
 * - When the optional offer_usage_orders ledger (see scripts/020-offer-usage-orders.sql)
 *   exists, a (order_id, offer_id) row is inserted first; a conflict means this order
 *   was already counted and the increment is skipped.
 *
 * The order, its items and the usage record are written in one transaction.
 */

type QueryFn = (text: string, params?: unknown[]) => Promise<any[]>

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

async function resolveInternalUserId(q: QueryFn, user: SessionUser): Promise<number | null> {
  const rows = await q(
    "SELECT id FROM users WHERE id::text = $1 OR clerk_id = $1 OR email = $2 LIMIT 1",
    [String(user.userId), user.email ?? ""]
  )
  return rows.length > 0 ? Number(rows[0].id) : null
}

export async function recordCouponUsage(
  q: QueryFn,
  orderId: number,
  coupon: AppliedCoupon | null,
  user: SessionUser | null,
  guest?: GuestContact | null
): Promise<void> {
  if (!coupon) return
  // Welcome coupons are only available to signed-in customers.
  if (!user && coupon.kind !== "offer") return

  const useLedger = await ledgerAvailable(q)

  if (coupon.kind === "offer" && coupon.offerId !== null) {
    if (useLedger && !(await claimLedgerRow(q, orderId, "offer", coupon.offerId))) return

    if (!user) {
      const guestEmail = normalizeGuestEmail(guest?.email)
      const guestPhone = guestEmail ? null : normalizeGuestPhone(guest?.phone)
      let guestRows: any[] = []
      if (guestEmail) {
        guestRows = await q(`SELECT id FROM offer_usage
          WHERE offer_id = $1 AND LOWER(user_email) = $2
          ORDER BY id LIMIT 1 FOR UPDATE`,
          [coupon.offerId, guestEmail]
        )
      } else if (guestPhone) {
        guestRows = await q(`SELECT id FROM offer_usage
          WHERE offer_id = $1 AND user_id = $2 AND user_email IS NULL
          ORDER BY id LIMIT 1 FOR UPDATE`,
          [coupon.offerId, guestPhone]
        )
      }
      if (guestRows.length > 0) {
        await q(
          `UPDATE offer_usage SET usage_count = COALESCE(usage_count, 0) + 1, order_id = $2 WHERE id = $1`,
          [guestRows[0].id, String(orderId)]
        )
      } else {
        // Without contact details, store an anonymous row that counts only toward the total.
        await q(
          `INSERT INTO offer_usage (offer_id, user_id, user_email, order_id, usage_count, created_at)
         VALUES ($1, $2, $3, $4, 1, NOW())`,
          [coupon.offerId, guestPhone, guestEmail, String(orderId)]
        )
      }
      return
    }

    const uid = String(user.userId)
    const email = user.email ?? null
    // Lock the user's usage row, if any, so concurrent orders count correctly.
    const existing = await q(
      `SELECT id FROM offer_usage
        WHERE offer_id = $1 AND (user_id = $2 OR ($3::text IS NOT NULL AND user_email = $3))
        ORDER BY id LIMIT 1 FOR UPDATE`,
      [coupon.offerId, uid, email]
    )
    if (existing.length > 0) {
      await q(
        "UPDATE offer_usage SET usage_count = COALESCE(usage_count, 0) + 1, order_id = $2 WHERE id = $1",
        [existing[0].id, String(orderId)]
      )
    } else {
      await q(
        `INSERT INTO offer_usage (offer_id, user_id, user_email, order_id, usage_count, created_at)
         VALUES ($1, $2, $3, $4, 1, NOW())`,
        [coupon.offerId, uid, email, String(orderId)]
      )
    }
    return
  }

  if (user && coupon.kind === "welcome" && coupon.welcomeCouponId != null) {
    const internalUserId = await resolveInternalUserId(q, user)
    if (internalUserId === null) return
    if (useLedger && !(await claimLedgerRow(q, orderId, "welcome", coupon.welcomeCouponId))) return

    const updated = await q(
      `UPDATE welcome_coupons_used
          SET is_redeemed = TRUE, redeemed_at = NOW()
        WHERE user_id = $1 AND welcome_coupon_id = $2
        RETURNING id`,
      [internalUserId, coupon.welcomeCouponId]
    )
    if (updated.length === 0) {
      await q(
        `INSERT INTO welcome_coupons_used (user_id, welcome_coupon_id, is_redeemed, redeemed_at, assigned_at)
         VALUES ($1, $2, TRUE, NOW(), NOW())
         ON CONFLICT (user_id, welcome_coupon_id)
         DO UPDATE SET is_redeemed = TRUE, redeemed_at = NOW()`,
        [internalUserId, coupon.welcomeCouponId]
      )
    }
  }
}

/**
 * Run the order insert, item inserts and usage recording in one transaction.
 * Falls back to sequential writes only if transactions are unavailable.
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
