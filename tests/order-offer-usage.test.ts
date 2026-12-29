import { register } from "node:module"

register("./helpers/checkout-loader.mjs", import.meta.url)

import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"

process.env.JWT_SECRET = "dummy-test-secret-dummy-test-secret-1234"
process.env.RAZORPAY_KEY_ID = "rzp_test_dummy"
process.env.RAZORPAY_KEY_SECRET = "dummy_razorpay_secret"

let dbMock: any, headersMock: any, ordersRoute: any, validateRoute: any, welcomeValidateRoute: any
let trackUsageRoute: any, welcomeUsedRoute: any, SignJWT: any

test.before(async () => {
  dbMock = await import("./mocks/checkout-database.mock.ts")
  headersMock = await import("./mocks/checkout-headers.mock.ts")
  ordersRoute = await import("../app/api/orders/route.ts")
  validateRoute = await import("../app/api/offers/validate/route.ts")
  welcomeValidateRoute = await import("../app/api/offers/welcome-coupons-validate/route.ts")
  trackUsageRoute = await import("../app/api/offers/track-usage/route.ts")
  welcomeUsedRoute = await import("../app/api/offers/welcome-coupon-used/route.ts")
  ;({ SignJWT } = await import("jose"))
})

function seed() {
  dbMock.resetDb()
  const db = dbMock.db
  db.users = [
    { id: 7, email: "shopper@example.com", clerk_id: null },
    { id: 8, email: "other@example.com", clerk_id: null },
  ]
  db.products.push({ id: 42, price: 900, category_id: 3, shop_category: "Both" })
  db.variants.push({ id: 5, product_id: 42, price: 900, mrp: 1200, status: "active" })
  db.offers.push({
    id: 11,
    is_active: true,
    offers: [{ type: "percentage", value: 10 }],
    minimum_order_value_inr: 0,
    minimum_order_value_aed: 0,
    maximum_order_value_inr: null,
    maximum_order_value_aed: null,
    usage_limit_per_user: null,
    total_usage_limit: null,
    shop_restriction: null,
    user_type_restriction: null,
    allowed_categories: null,
    excluded_categories: null,
  })
  db.welcomeCoupons.push({
    id: 3,
    code: "WELCOME50",
    discount_type: "flat",
    discount_value_inr: 50,
    discount_value_aed: 5,
    minimum_purchase_inr: 0,
    minimum_purchase_aed: 0,
    max_purchase_inr: 0,
    max_purchase_aed: 0,
    user_type_restriction: "all",
    is_active: true,
    valid_from: null,
    valid_to: null,
  })
}

async function loginAs(userId: number, email: string) {
  const token = await new SignJWT({ userId, email })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.JWT_SECRET))
  headersMock.setAuthToken(token)
}

function orderBody(overrides: Record<string, unknown> = {}) {
  return {
    customerName: "Test Shopper",
    customerPhone: "9999999999",
    customerEmail: "shopper@example.com",
    orderType: "delivery",
    paymentMethod: "prepaid",
    deliveryState: "Kerala",
    currency: "INR",
    couponCode: "SPIN10AB12",
    couponType: "offer",
    items: [{ menuItemId: 42, variantId: 5, quantity: 2 }],
    ...overrides,
  }
}

async function post(handler: any, url: string, body: Record<string, unknown>) {
  const res = await handler.POST(
    new Request(url, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  )
  return { status: res.status, json: await res.json().catch(() => ({})) }
}

let capturedSequence = 0

function capturedBody(overrides: Record<string, unknown> = {}) {
  const suffix = "CAPTURED" + (++capturedSequence)
  const orderId = "order_" + suffix
  const paymentId = "pay_" + suffix
  const amount = overrides.couponCode === "WELCOME50" ? 182000 : 169000
  razorpayRecords.orders[orderId] = { id: orderId, amount, currency: "INR" }
  razorpayRecords.payments[paymentId] = { id: paymentId, order_id: orderId, amount, currency: "INR", status: "captured" }
  return orderBody({
    paymentMethod: "upi",
    paymentId,
    razorpayOrderId: orderId,
    razorpayPaymentId: paymentId,
    razorpaySignature: sign(orderId, paymentId),
    ...overrides,
  })
}

const postOrder = (body: Record<string, unknown>) => post(ordersRoute, "https://example.com/api/orders", body)

function usageCountFor(userId: string) {
  return dbMock.db.offerUsage
    .filter((u: any) => Number(u.offer_id) === 11 && String(u.user_id) === userId)
    .reduce((sum: number, u: any) => sum + Number(u.usage_count ?? 0), 0)
}

function sign(orderId: string, paymentId: string) {
  return crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!).update(orderId + "|" + paymentId).digest("hex")
}

const razorpayRecords: { orders: Record<string, any>; payments: Record<string, any> } = { orders: {}, payments: {} }
;(globalThis as any).fetch = async (url: string) => {
  const u = String(url)
  if (u.startsWith("https://api.razorpay.com/v1/")) {
    const [kind, id] = u.replace("https://api.razorpay.com/v1/", "").split("/")
    const rec = kind === "orders" ? razorpayRecords.orders[id] : razorpayRecords.payments[id]
    return new Response(JSON.stringify(rec ?? { error: "not found" }), { status: rec ? 200 : 404 })
  }
  throw new Error("Unexpected fetch " + u)
}

test("offer usage is recorded once for the session user when an order is created", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  const result = await postOrder(capturedBody())
  assert.equal(result.status, 200)
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal(usageCountFor("7"), 1)
  assert.equal(dbMock.db.offerUsage[0].user_email, "shopper@example.com")
})

test("welcome coupon usage is recorded for the session user when an order is created", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  const result = await postOrder(capturedBody({ couponCode: "WELCOME50", couponType: "welcome" }))
  assert.equal(result.status, 200)
  assert.equal(dbMock.db.welcomeUsed.length, 1)
  assert.equal(Number(dbMock.db.welcomeUsed[0].user_id), 7)
  assert.equal(dbMock.db.welcomeUsed[0].is_redeemed, true)
})

test("usage is not recorded when the order is rejected with 409 or 400", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  const mismatch = await postOrder(capturedBody({ totalAmount: 1 }))
  assert.equal(mismatch.status, 409)
  const badCoupon = await postOrder(capturedBody({ couponCode: "NOPE123" }))
  assert.equal(badCoupon.status, 400)
  const badQuantity = await postOrder(capturedBody({ items: [{ menuItemId: 42, variantId: 5, quantity: 0 }] }))
  assert.equal(badQuantity.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
  assert.equal(dbMock.db.offerUsage.length, 0)
})

test("usage is not recorded when the online payment check fails", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  razorpayRecords.orders["order_LOW2"] = { id: "order_LOW2", amount: 100, currency: "INR" }
  razorpayRecords.payments["pay_LOW2"] = { id: "pay_LOW2", order_id: "order_LOW2", amount: 100, currency: "INR", status: "captured" }
  const result = await postOrder(capturedBody({
    paymentMethod: "upi",
    paymentId: "pay_LOW2",
    razorpayOrderId: "order_LOW2",
    razorpayPaymentId: "pay_LOW2",
    razorpaySignature: sign("order_LOW2", "pay_LOW2"),
  }))
  assert.equal(result.status, 409)
  assert.equal(dbMock.db.orders.length, 0)
  assert.equal(dbMock.db.offerUsage.length, 0)

  const badSignature = await postOrder(capturedBody({
    paymentMethod: "upi",
    paymentId: "pay_LOW2",
    razorpayOrderId: "order_LOW2",
    razorpayPaymentId: "pay_LOW2",
    razorpaySignature: "0".repeat(64),
  }))
  assert.equal(badSignature.status, 400)
  assert.equal(dbMock.db.offerUsage.length, 0)
})

test("usage is recorded for a payment-verified online order", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  // 1800 - 180 + 70 delivery = 1690
  razorpayRecords.orders["order_OK2"] = { id: "order_OK2", amount: 169000, currency: "INR" }
  razorpayRecords.payments["pay_OK2"] = { id: "pay_OK2", order_id: "order_OK2", amount: 169000, currency: "INR", status: "captured" }
  const result = await postOrder(capturedBody({
    paymentMethod: "upi",
    paymentId: "pay_OK2",
    razorpayOrderId: "order_OK2",
    razorpayPaymentId: "pay_OK2",
    razorpaySignature: sign("order_OK2", "pay_OK2"),
  }))
  assert.equal(result.status, 200)
  assert.equal(usageCountFor("7"), 1)
})

test("order and usage are rolled back together when writing the order fails", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  dbMock.db.failItemInsert = true
  const result = await postOrder(capturedBody())
  assert.equal(result.status, 500)
  assert.equal(dbMock.db.orders.length, 0)
  assert.equal(dbMock.db.offerUsage.length, 0)
})

test("usage is recorded against the session user and a body userId is ignored", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  const result = await postOrder(capturedBody({ userId: 8 }))
  assert.equal(result.status, 200)
  assert.equal(usageCountFor("7"), 1)
  assert.equal(usageCountFor("8"), 0)
})

test("the same order is not counted twice when the usage ledger is present", async () => {
  seed()
  dbMock.db.ledgerEnabled = true
  await loginAs(7, "shopper@example.com")
  const result = await postOrder(capturedBody())
  assert.equal(result.status, 200)
  assert.equal(dbMock.db.ledger.length, 1)
  const usage = await import("../lib/pricing/offer-usage.ts")
  const q = async (text: string, params: unknown[] = []) => dbMock.sql.query(text, params)
  await usage.writeOrderWithUsage((tq: any) => usage.recordCouponUsage(tq, Number(dbMock.db.orders[0].id), { code: "SPIN10AB12", kind: "offer", offerId: 11, discountAmount: 180 }, { userId: 7, email: "shopper@example.com" }, null, { method: "upi", status: "paid" }))
  assert.equal(usageCountFor("7"), 1)
})

test("the old usage endpoints no longer record anything", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  const a = await post(trackUsageRoute, "https://example.com/api/offers/track-usage", { offerId: 11, userId: 7, userEmail: "shopper@example.com" })
  const b = await post(welcomeUsedRoute, "https://example.com/api/offers/welcome-coupon-used", { userId: 7, couponCode: "WELCOME50" })
  assert.equal(a.status, 410)
  assert.equal(b.status, 410)
  assert.equal(dbMock.db.offerUsage.length, 0)
  assert.equal(dbMock.db.welcomeUsed.length, 0)
})

test("offer validation uses the session user and ignores a body userId", async () => {
  seed()
  dbMock.db.offers[0].usage_limit_per_user = 1
  dbMock.db.offerUsage.push({ id: 1, offer_id: 11, user_id: "7", user_email: "shopper@example.com", usage_count: 1 })
  await loginAs(7, "shopper@example.com")
  // Body claims to be another user who has not used the offer.
  const result = await post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", userId: 8, currency: "INR",
  })
  assert.equal(result.status, 400)
})

test("offer validation for guests ignores a body userId and stays non-user-specific", async () => {
  seed()
  dbMock.db.offers[0].usage_limit_per_user = 1
  dbMock.db.offerUsage.push({ id: 1, offer_id: 11, user_id: "8", user_email: "other@example.com", usage_count: 1 })
  headersMock.setAuthToken(undefined)
  const result = await post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", userId: 8, currency: "INR",
  })
  assert.equal(result.status, 200)
  assert.equal(result.json.valid, true)
})

test("welcome coupon validation uses the session user and ignores a body userId", async () => {
  seed()
  dbMock.db.welcomeUsed.push({ id: 1, user_id: 7, welcome_coupon_id: 3, is_redeemed: true })
  await loginAs(7, "shopper@example.com")
  const result = await post(welcomeValidateRoute, "https://example.com/api/offers/welcome-coupons-validate", {
    couponCode: "WELCOME50", orderTotal: 1800, currency: "INR", userId: 8, userEmail: "other@example.com",
  })
  assert.equal(result.status, 400)

  headersMock.setAuthToken(undefined)
  const guest = await post(welcomeValidateRoute, "https://example.com/api/offers/welcome-coupons-validate", {
    couponCode: "WELCOME50", orderTotal: 1800, currency: "INR", userId: 8, userEmail: "other@example.com",
  })
  assert.equal(guest.status, 401)
})

test("per-user offer limit is enforced after usage is recorded by order creation", async () => {
  seed()
  dbMock.db.offers[0].usage_limit_per_user = 1
  await loginAs(7, "shopper@example.com")
  const first = await postOrder(capturedBody())
  assert.equal(first.status, 200)
  assert.equal(usageCountFor("7"), 1)
  const second = await postOrder(capturedBody())
  assert.equal(second.status, 400)
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal(usageCountFor("7"), 1)

  const check = await post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", currency: "INR",
  })
  assert.equal(check.status, 400)
})

test("welcome coupon cannot be reused after order creation records it", async () => {
  seed()
  await loginAs(7, "shopper@example.com")
  const first = await postOrder(capturedBody({ couponCode: "WELCOME50", couponType: "welcome" }))
  assert.equal(first.status, 200)
  const second = await postOrder(capturedBody({ couponCode: "WELCOME50", couponType: "welcome" }))
  assert.equal(second.status, 400)
  assert.equal(dbMock.db.orders.length, 1)
})
