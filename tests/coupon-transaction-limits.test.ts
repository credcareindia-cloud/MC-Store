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


test.beforeEach(() => {
  seed()
  headersMock.setAuthToken(undefined)
  dbMock.setOrderInsertBarrier(null)
})

function statuses(results: { status: number }[]) {
  return results.map((r) => r.status).sort()
}

test("parallel orders by the same customer respect the per-user limit", async () => {
  dbMock.db.offers[0].usage_limit_per_user = 1
  await loginAs(7, "shopper@example.com")
  dbMock.setOrderInsertBarrier(2)
    const results = await Promise.all([postOrder(capturedBody()), postOrder(capturedBody())])
  assert.deepEqual(statuses(results), [200, 409])
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal(usageCountFor("7"), 1)
})

test("parallel guest orders with the same email respect the per-user limit", async () => {
  dbMock.db.offers[0].usage_limit_per_user = 1
  dbMock.setOrderInsertBarrier(2)
    const results = await Promise.all([
    postOrder(capturedBody({ customerEmail: "Visitor@example.com" })),
    postOrder(capturedBody({ customerEmail: " visitor@example.com ", customerPhone: "9777777777" })),
  ])
  assert.deepEqual(statuses(results), [200, 409])
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal(usageCountFor("visitor@example.com"), 1)
})

test("parallel orders by different customers respect the total limit", async () => {
  dbMock.db.offers[0].total_usage_limit = 1
  dbMock.db.ledgerEnabled = true
  dbMock.setOrderInsertBarrier(3)
    const results = await Promise.all([
    postOrder(capturedBody({ customerEmail: "one@example.com" })),
    postOrder(capturedBody({ customerEmail: "two@example.com" })),
    postOrder(capturedBody({ customerEmail: "", customerPhone: "9888888888" })),
  ])
  assert.deepEqual(statuses(results), [200, 409, 409])
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal(dbMock.db.offerUsage.reduce((n: number, u: any) => n + Number(u.usage_count), 0), 1)
  assert.equal(dbMock.db.ledger.length, 1)
})

for (const assigned of [false, true]) {
  test("parallel welcome coupon redemption succeeds once" + (assigned ? " when the coupon was assigned" : ""), async () => {
    await loginAs(7, "shopper@example.com")
    if (assigned) dbMock.db.welcomeUsed.push({ id: 1, user_id: 7, welcome_coupon_id: 3, is_redeemed: false })
    const welcome = { couponCode: "WELCOME50", couponType: "welcome" }
    dbMock.setOrderInsertBarrier(2)
    const results = await Promise.all([postOrder(capturedBody(welcome)), postOrder(capturedBody(welcome))])
    assert.deepEqual(statuses(results), [200, 409])
    assert.equal(dbMock.db.orders.length, 1)
    assert.equal(dbMock.db.welcomeUsed.length, 1)
    assert.equal(dbMock.db.welcomeUsed[0].is_redeemed, true)
  })
}

test("an unresolved welcome coupon user rolls back the order", async () => {
  const usage = await import("../lib/pricing/offer-usage.ts")
  await assert.rejects(
    usage.writeOrderWithUsage(async (q: any) => {
      const rows = await q("INSERT INTO orders VALUES ()", [])
      await usage.recordCouponUsage(
        q, Number(rows[0].id),
        { code: "WELCOME50", kind: "welcome", offerId: null, welcomeCouponId: 3, discountAmount: 50 },
        { userId: 999, email: "shopper@example.com" },
        null, { method: "upi", status: "paid" }
      )
    }),
    (err: any) => err.status === 409
  )
  assert.equal(dbMock.db.orders.length, 0)
  assert.equal(dbMock.db.welcomeUsed.length, 0)
})

test("prepaid, bank transfer and orders without a payment method consume no coupons", async () => {
  dbMock.db.ledgerEnabled = true
  await loginAs(7, "shopper@example.com")
  for (const method of ["prepaid", "bank_transfer", undefined]) {
    assert.equal((await postOrder(orderBody({ paymentMethod: method }))).status, 200)
    assert.equal((await postOrder(orderBody({ paymentMethod: method, couponCode: "WELCOME50", couponType: "welcome" }))).status, 200)
  }
  headersMock.setAuthToken(undefined)
  assert.equal((await postOrder(orderBody({ customerEmail: "visitor@example.com" }))).status, 200)
  assert.equal(dbMock.db.orders.length, 7)
  assert.equal(dbMock.db.offerUsage.length, 0)
  assert.equal(dbMock.db.welcomeUsed.length, 0)
  assert.equal(dbMock.db.ledger.length, 0)

  const usage = await import("../lib/pricing/offer-usage.ts")
  assert.equal(usage.shouldRecordCouponUsage({ method: "upi", status: "paid" }), true)
  assert.equal(usage.shouldRecordCouponUsage({ method: "upi", status: "pending" }), false)
  assert.equal(usage.shouldRecordCouponUsage({ method: "cod", status: "pending" }), false)
})

test("coupon usage identifies signed-in users by primary key only", async () => {
  dbMock.db.users = [
    { id: 8, email: "other@example.com", clerk_id: "7" },
  ]
  dbMock.db.offers[0].usage_limit_per_user = 2
  await loginAs(7, "other@example.com")
  const preview = await post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", currency: "INR",
  })
  assert.equal(preview.status, 400)
  assert.equal((await postOrder(capturedBody())).status, 400)
  assert.equal((await postOrder(capturedBody({ couponCode: "WELCOME50", couponType: "welcome" }))).status, 400)
  const welcomePreview = await post(welcomeValidateRoute, "https://example.com/api/offers/welcome-coupons-validate", {
    couponCode: "WELCOME50", orderTotal: 1800, currency: "INR",
  })
  assert.equal(welcomePreview.status, 400)
  assert.equal(dbMock.db.offerUsage.length, 0)
  assert.equal(dbMock.db.welcomeUsed.length, 0)
})

test("signed-in usage uses the account email stored for the primary key", async () => {
  await loginAs(7, "outdated@example.com")
  assert.equal((await postOrder(capturedBody())).status, 200)
  assert.equal(dbMock.db.offerUsage[0].user_id, "7")
  assert.equal(dbMock.db.offerUsage[0].user_email, "shopper@example.com")
})
