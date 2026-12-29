import { NextRequest, NextResponse } from "next/server"
import Razorpay from "razorpay"
import { query } from "@/lib/db"
import { cookies } from "next/headers"
import { jwtVerify } from "jose"
import {
  calculateCheckoutTotals,
  findPriceMismatch,
  CheckoutPricingError,
  PRICE_CHANGED_MESSAGE,
  toMinorUnits,
} from "@/lib/pricing/checkout-total"

// Helper function to get active Razorpay account credentials
async function getActiveRazorpayCredentials() {
  let activeAccount = "1"
  try {
    const rows = await query<{ value: string }>(
      "SELECT value FROM settings WHERE key = 'active_razorpay_account' LIMIT 1"
    )
    if (rows[0]?.value) {
      activeAccount = rows[0].value
    }
  } catch (error) {
    console.warn("Could not read active_razorpay_account from settings, defaulting to 1:", error)
  }

  // Check all standard Razorpay env variable formats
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

  if (!keyId || !keySecret) {
    throw new Error(
      `Razorpay credentials missing. Please set RAZORPAY_KEY_ID & RAZORPAY_KEY_SECRET (or RAZORPAY_ACCOUNT_${activeAccount}_KEY_ID & RAZORPAY_ACCOUNT_${activeAccount}_KEY_SECRET) in .env`
    )
  }

  return { keyId, keySecret, accountNumber: activeAccount }
}

async function getSessionUser() {
  try {
    const cookieStore = await cookies()
    const token = cookieStore.get("auth-token")?.value
    if (!token) return null
    const secret = process.env.JWT_SECRET
    if (!secret) return null
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret))
    if (payload.userId === undefined || payload.userId === null) return null
    return { userId: payload.userId as number | string, email: (payload.email as string) ?? null }
  } catch {
    return null
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json()
    const { currency, receipt } = body

    if (!currency || !['INR', 'AED'].includes(currency)) {
      return NextResponse.json(
        { error: "Invalid currency. Only INR and AED are supported" },
        { status: 400 }
      )
    }

    if (!receipt || typeof receipt !== 'string' || receipt.length < 5) {
      return NextResponse.json(
        { error: "Invalid receipt ID" },
        { status: 400 }
      )
    }

    // The store order does not exist yet at this point, so the payable amount is
    // calculated on the server from the cart lines, coupon and delivery details.
    // Any amount in the request body is not used.
    const user = await getSessionUser()
    let totals
    try {
      totals = await calculateCheckoutTotals({ ...body, currency }, user)
    } catch (pricingError) {
      if (pricingError instanceof CheckoutPricingError) {
        return NextResponse.json({ error: pricingError.message }, { status: pricingError.status })
      }
      throw pricingError
    }

    const mismatch = findPriceMismatch(body, totals)
    if (mismatch) {
      // A stale cart total is reported so the customer can refresh before paying.
      return NextResponse.json({ error: PRICE_CHANGED_MESSAGE }, { status: 409 })
    }

    const amount = totals.total
    if (!amount || amount <= 0) {
      return NextResponse.json(
        { error: "Invalid amount" },
        { status: 400 }
      )
    }

    // Limit amount to prevent abuse (max 100,000 INR or 5,000 AED)
    const maxAmount = currency === 'INR' ? 100000 : 5000
    if (amount > maxAmount) {
      return NextResponse.json(
        { error: `Amount cannot exceed ${currency} ${maxAmount}` },
        { status: 400 }
      )
    }

    // Get active Razorpay credentials dynamically
    const { keyId, keySecret } = await getActiveRazorpayCredentials()

    // Initialize Razorpay with active account credentials
    const razorpay = new Razorpay({
      key_id: keyId,
      key_secret: keySecret,
    })

    const order = await razorpay.orders.create({
      amount: toMinorUnits(amount),
      currency: currency,
      receipt: receipt,
      notes: {
        order_id: receipt,
        created_at: new Date().toISOString(),
        source: 'motoclub'
      },
    })

    return NextResponse.json({
      orderId: order.id,
      amount: order.amount,
      currency: order.currency,
      key: keyId,
      receipt: order.receipt
    })
  } catch (error) {
    console.error("Payment order creation failed:", error)
    return NextResponse.json(
      { error: "Failed to create payment order" },
      { status: 500 }
    )
  }
}
