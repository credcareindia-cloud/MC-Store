import crypto from "crypto"
import { query } from "@/lib/db"

/**
 * Confirms an online payment with Razorpay before an order is recorded as paid.
 *
 * Checks:
 * - the checkout signature matches the Razorpay order and payment ids
 * - the payment belongs to that Razorpay order
 * - the payment is captured (an authorised but uncaptured payment is not accepted)
 * - the Razorpay order amount and the payment amount equal the server-calculated total
 * - the currency matches
 */

export type PaymentCheckResult =
  | { ok: true }
  | { ok: false; status: number; error: string }

async function getActiveRazorpayCredentials() {
  let activeAccount = "1"
  try {
    const rows = await query<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'active_razorpay_account' LIMIT 1"
    )
    if (rows[0]?.value) activeAccount = rows[0].value
  } catch {
    // fall back to account 1
  }
  const keyId =
    process.env[`RAZORPAY_ACCOUNT_${activeAccount}_KEY_ID`] ||
    process.env.RAZORPAY_KEY_ID ||
    process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID ||
    process.env.RAZORPAY_ACCOUNT_1_KEY_ID ||
    ""
  const keySecret =
    process.env[`RAZORPAY_ACCOUNT_${activeAccount}_KEY_SECRET`] ||
    process.env.RAZORPAY_KEY_SECRET ||
    process.env.RAZORPAY_SECRET ||
    process.env.RAZORPAY_ACCOUNT_1_KEY_SECRET ||
    ""
  return { keyId, keySecret }
}

const RAZORPAY_LOOKUP_TIMEOUT_MS = 10_000

async function razorpayGet(path: string, keyId: string, keySecret: string): Promise<Record<string, any> | null> {
  const res = await fetch(`https://api.razorpay.com/v1/${path}`, {
    headers: { Authorization: "Basic " + Buffer.from(`${keyId}:${keySecret}`).toString("base64") },
    cache: "no-store",
    signal: AbortSignal.timeout(RAZORPAY_LOOKUP_TIMEOUT_MS),
  })
  if (res.status === 400 || res.status === 404) return null
  if (!res.ok) throw new Error(`Razorpay lookup failed with status ${res.status}`)
  return (await res.json()) as Record<string, any>
}

export async function verifyRazorpayPaymentForOrder(input: {
  razorpayOrderId: unknown
  razorpayPaymentId: unknown
  razorpaySignature: unknown
  expectedMinorAmount: number
  currency: string
}): Promise<PaymentCheckResult> {
  const orderId = typeof input.razorpayOrderId === "string" ? input.razorpayOrderId : ""
  const paymentId = typeof input.razorpayPaymentId === "string" ? input.razorpayPaymentId : ""
  const signature = typeof input.razorpaySignature === "string" ? input.razorpaySignature : ""

  if (!/^order_[A-Za-z0-9]+$/.test(orderId) || !/^pay_[A-Za-z0-9]+$/.test(paymentId) || !/^[a-f0-9]{64}$/i.test(signature)) {
    return { ok: false, status: 400, error: "Payment verification required for UPI orders. Please complete the payment process." }
  }

  const { keyId, keySecret } = await getActiveRazorpayCredentials()
  if (!keyId || !keySecret) {
    return { ok: false, status: 500, error: "Payment verification is unavailable" }
  }

  const expected = crypto.createHmac("sha256", keySecret).update(`${orderId}|${paymentId}`).digest("hex")
  const a = Buffer.from(signature, "hex")
  const b = Buffer.from(expected, "hex")
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return { ok: false, status: 400, error: "Payment signature verification failed" }
  }

  let payment: Record<string, any> | null
  let order: Record<string, any> | null
  try {
    ;[payment, order] = await Promise.all([
      razorpayGet(`payments/${paymentId}`, keyId, keySecret),
      razorpayGet(`orders/${orderId}`, keyId, keySecret),
    ])
  } catch (error) {
    console.error("Razorpay payment lookup failed:", error instanceof Error ? error.message : "unknown")
    return { ok: false, status: 502, error: "Payment verification failed. Please try again." }
  }

  if (!payment || !order) {
    return { ok: false, status: 400, error: "Payment could not be verified" }
  }
  if (payment.order_id !== orderId) {
    return { ok: false, status: 400, error: "Payment could not be verified" }
  }
  if (payment.status !== "captured") {
    return { ok: false, status: 400, error: "Payment has not been completed" }
  }

  // Razorpay amounts are in minor units; allow a 1 minor-unit rounding tolerance.
  const orderAmount = Number(order.amount)
  const paidAmount = Number(payment.amount)
  if (
    !Number.isFinite(orderAmount) ||
    !Number.isFinite(paidAmount) ||
    Math.abs(orderAmount - input.expectedMinorAmount) > 1 ||
    Math.abs(paidAmount - input.expectedMinorAmount) > 1
  ) {
    return { ok: false, status: 409, error: "Prices have changed, please refresh" }
  }
  if (String(order.currency) !== input.currency || String(payment.currency) !== input.currency) {
    return { ok: false, status: 409, error: "Prices have changed, please refresh" }
  }
  return { ok: true }
}
