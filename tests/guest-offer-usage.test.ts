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
})

const coupon = { code: "SPIN10AB12", kind: "offer" as const, offerId: 11, discountAmount: 180 }
const q = async (text: string, params: unknown[] = []) => dbMock.sql.query(text, params)

function usageRows() {
  return dbMock.db.offerUsage.map((u: any) => ({ user_id: u.user_id, user_email: u.user_email, usage_count: Number(u.usage_count) }))
}

test("guest orders increment usage under the normalized email", async () => {
  const first = await postOrder(capturedBody({ customerEmail: "  Visitor@EXAMPLE.com " }))
  const second = await postOrder(capturedBody({ customerEmail: "visitor@example.com", customerPhone: "9777777777" }))
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.deepEqual(usageRows(), [{ user_id: "visitor@example.com", user_email: "visitor@example.com", usage_count: 2 }])
})

test("a second guest order with the same email hits the per-user limit", async () => {
  dbMock.db.offers[0].usage_limit_per_user = 1
  assert.equal((await postOrder(capturedBody({ customerEmail: "Visitor@example.com" }))).status, 200)
  const second = await postOrder(capturedBody({ customerEmail: " visitor@EXAMPLE.com", customerPhone: "9777777777" }))
  assert.equal(second.status, 400)
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal((await postOrder(capturedBody({ customerEmail: "another@example.com", customerPhone: "9666666666" }))).status, 200)
})

test("a second guest order with the same phone hits the per-user limit", async () => {
  dbMock.db.offers[0].usage_limit_per_user = 1
  assert.equal((await postOrder(capturedBody({ customerEmail: "", customerPhone: "98888-88888" }))).status, 200)
  assert.deepEqual(usageRows(), [{ user_id: "guest-phone:9888888888", user_email: null, usage_count: 1 }])
  assert.equal((await postOrder(capturedBody({ customerEmail: "", customerPhone: "9888888888" }))).status, 400)
  assert.equal(dbMock.db.orders.length, 1)
})

test("the total limit counts guest orders", async () => {
  dbMock.db.offers[0].total_usage_limit = 2
  assert.equal((await postOrder(capturedBody({ customerEmail: "one@example.com" }))).status, 200)
  assert.equal((await postOrder(capturedBody({ customerEmail: "", customerPhone: "222" }))).status, 200)
  assert.deepEqual(usageRows(), [
    { user_id: "one@example.com", user_email: "one@example.com", usage_count: 1 },
    { user_id: null, user_email: null, usage_count: 1 },
  ])
  assert.equal((await postOrder(capturedBody({ customerEmail: "three@example.com" }))).status, 400)
  await loginAs(7, "shopper@example.com")
  assert.equal((await postOrder(capturedBody())).status, 400)
  assert.equal(dbMock.db.orders.length, 2)
})

test("guest usage is not counted twice when the ledger exists", async () => {
  dbMock.db.ledgerEnabled = true
  for (const contact of [
    { customerEmail: "visitor@example.com", customerPhone: "9888888888" },
    { customerEmail: "", customerPhone: "9888888888" },
    { customerEmail: "", customerPhone: "222" },
  ]) {
    assert.equal((await postOrder(capturedBody(contact))).status, 200)
    const orderId = Number(dbMock.db.orders[dbMock.db.orders.length - 1].id)
    const usage = await import("../lib/pricing/offer-usage.ts")
    await usage.writeOrderWithUsage((tq: any) => usage.recordCouponUsage(tq, orderId, coupon, null, { email: contact.customerEmail, phone: contact.customerPhone }, { method: "upi", status: "paid" }))
  }
  assert.deepEqual(usageRows().map((u: any) => u.usage_count), [1, 1, 1])
  assert.equal(dbMock.db.ledger.length, 3)
})

test("guest orders do not record welcome coupon usage", async () => {
  const usage = await import("../lib/pricing/offer-usage.ts")
  const welcome = { code: "WELCOME50", kind: "welcome", offerId: null, welcomeCouponId: 3, discountAmount: 50 } as any
  dbMock.db.ledgerEnabled = true
  await assert.rejects(
    usage.recordCouponUsage(q, 1, welcome, null, { email: "visitor@example.com", phone: "9888888888" }, { method: "upi", status: "paid" }),
    (err: any) => err.status === 409
  )
  const result = await postOrder(capturedBody({ couponCode: "WELCOME50", couponType: "welcome", customerEmail: "visitor@example.com" }))
  assert.equal(result.status, 401)
  assert.equal(dbMock.db.welcomeUsed.length, 0)
  assert.equal(dbMock.db.offerUsage.length, 0)
  assert.equal(dbMock.db.ledger.length, 0)
})

test("guest email inherits coupon usage from the matching account", async () => {
  dbMock.db.users[0].email = " Shopper@EXAMPLE.com "
  dbMock.db.offers[0].usage_limit_per_user = 1
  await loginAs(7, "shopper@example.com")
  assert.equal((await postOrder(capturedBody())).status, 200)
  headersMock.setAuthToken(undefined)

  const contact = { customerEmail: "  SHOPPER@example.com ", customerPhone: "9888888888" }
  const preview = await post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", currency: "INR", ...contact,
  })
  assert.equal(preview.status, 400, JSON.stringify(preview.json))
  assert.equal((await postOrder(capturedBody(contact))).status, 400)

  const usage = await import("../lib/pricing/offer-usage.ts")
  await assert.rejects(
    usage.writeOrderWithUsage((tq: any) => usage.recordCouponUsage(
      tq, 999, coupon, null, { email: contact.customerEmail }, { method: "upi", status: "paid" }
    )),
    (err: any) => err.status === 409
  )
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal(usageCountFor("7"), 1)
  assert.equal((await postOrder(capturedBody({ customerEmail: "other@example.com" }))).status, 200)
})

test("signed-in account inherits guest coupon usage for its own email", async () => {
  dbMock.db.offers[0].usage_limit_per_user = 1
  assert.equal((await postOrder(capturedBody({ customerEmail: " SHOPPER@example.com " }))).status, 200)

  await loginAs(7, "shopper@example.com")
  const contact = { customerEmail: "different-contact@example.com", customerPhone: "9888888888" }
  const preview = await post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", currency: "INR", ...contact,
  })
  assert.equal(preview.status, 400, JSON.stringify(preview.json))
  assert.equal((await postOrder(capturedBody(contact))).status, 400)

  const usage = await import("../lib/pricing/offer-usage.ts")
  await assert.rejects(
    usage.writeOrderWithUsage((tq: any) => usage.recordCouponUsage(
      tq, 999, coupon, { userId: 7 }, null, { method: "upi", status: "paid" }
    )),
    (err: any) => err.status === 409
  )
  await loginAs(8, "other@example.com")
  assert.equal((await postOrder(capturedBody())).status, 200)
  assert.equal(dbMock.db.orders.length, 2)
})

test("guest and account usage are summed once across both identities", async () => {
  dbMock.db.offers[0].usage_limit_per_user = 2
  dbMock.db.offerUsage.push(
    { id: 1, offer_id: 11, user_id: "7", user_email: "shopper@example.com", order_id: "100", usage_count: 1 },
    { id: 2, offer_id: 11, user_id: null, user_email: " SHOPPER@example.com ", order_id: "101", usage_count: 1 },
    { id: 3, offer_id: 11, user_id: "8", user_email: "shopper@example.com", order_id: "102", usage_count: 1 },
  )
  const pricing = await import("../lib/pricing/checkout-total.ts")
  const guest = await pricing.resolveCouponIdentity(q, null, { email: "shopper@example.com" })
  const account = await pricing.resolveCouponIdentity(q, { userId: 7 })
  assert.equal(await pricing.countCouponUsage(q, 11, guest), 2)
  assert.equal(await pricing.countCouponUsage(q, 11, account), 2)
})
