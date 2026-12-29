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

type Usage = { user_id: string | null; user_email: string | null; usage_count: number }

async function assertAgree(opts: {
  limits: { perUser?: number; total?: number }
  usage: Usage[]
  contact?: { customerEmail?: string; customerPhone?: string }
  signedIn?: boolean
  expected: number
}) {
  seed()
  headersMock.setAuthToken(undefined)
  const db = dbMock.db
  db.offers[0].usage_limit_per_user = opts.limits.perUser ?? null
  db.offers[0].total_usage_limit = opts.limits.total ?? null
  db.offerUsage.push(...opts.usage.map((u, i) => ({ id: i + 1, offer_id: 11, order_id: String(100 + i), ...u })))
  if (opts.signedIn) await loginAs(7, "shopper@example.com")
  const contact = opts.contact ?? { customerEmail: "visitor@example.com", customerPhone: "9888888888" }
  const preview = await post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", currency: "INR", ...contact,
  })
  const order = await postOrder(capturedBody(contact))
  assert.equal(preview.status, opts.expected, "preview: " + JSON.stringify(preview.json))
  assert.equal(order.status, opts.expected, "order: " + JSON.stringify(order.json))
  assert.equal(db.orders.length, opts.expected === 200 ? 1 : 0)
}

test("preview and order creation agree on a guest identified by email", async () => {
  const usage = [
    { user_id: null, user_email: "VISITOR@example.com", usage_count: 1 },
    { user_id: null, user_email: "visitor@example.com", usage_count: 1 },
  ]
  await assertAgree({
    limits: { perUser: 2 }, usage,
    contact: { customerEmail: "  Visitor@EXAMPLE.com ", customerPhone: "9888888888" },
    expected: 400,
  })
  await assertAgree({
    limits: { perUser: 2 }, usage,
    contact: { customerEmail: "another@example.com", customerPhone: "9888888888" },
    expected: 200,
  })
})

test("preview and order creation agree on a guest identified by phone", async () => {
  const usage = [{ user_id: "guest-phone:9888888888", user_email: null, usage_count: 1 }]
  await assertAgree({
    limits: { perUser: 1 }, usage,
    contact: { customerEmail: "", customerPhone: "98888-88888" },
    expected: 400,
  })
  await assertAgree({
    limits: { perUser: 1 }, usage,
    contact: { customerEmail: "", customerPhone: "9777777777" },
    expected: 200,
  })
})

test("preview and order creation ignore a short phone and rows stored under a generic id", async () => {
  const usage = [
    { user_id: "guest", user_email: null, usage_count: 5 },
    { user_id: "guest-phone:123", user_email: null, usage_count: 5 },
  ]
  await assertAgree({ limits: { perUser: 1 }, usage, contact: { customerEmail: "", customerPhone: "123" }, expected: 200 })
  await assertAgree({ limits: { perUser: 1 }, usage, expected: 200 })
})

test("preview and order creation agree on total limits summed across usage counts", async () => {
  const usage = [{ user_id: "8", user_email: "other@example.com", usage_count: 3 }]
  await assertAgree({ limits: { total: 3 }, usage, expected: 400 })
  await assertAgree({ limits: { total: 4 }, usage, expected: 200 })
  await assertAgree({
    limits: { total: 3 }, usage: [{ user_id: "8", user_email: "other@example.com", usage_count: 3 }],
    signedIn: true, contact: { customerEmail: "shopper@example.com", customerPhone: "9888888888" }, expected: 400,
  })
})

test("preview and order creation agree on summed limits for a signed-in customer", async () => {
  const usage = [
    { user_id: "7", user_email: "shopper@example.com", usage_count: 1 },
    { user_id: "7", user_email: "shopper@example.com", usage_count: 1 },
  ]
  await assertAgree({
    limits: { perUser: 2 }, usage, signedIn: true,
    contact: { customerEmail: "shopper@example.com", customerPhone: "9888888888" }, expected: 400,
  })
})

test("preview and order creation agree after a signed-in customer records usage", async () => {
  seed()
  headersMock.setAuthToken(undefined)
  dbMock.db.offers[0].usage_limit_per_user = 2
  dbMock.db.offers[0].total_usage_limit = 2
  await loginAs(7, "shopper@example.com")
  const first = await postOrder(capturedBody())
  assert.equal(first.status, 200)
  const preview = () => post(validateRoute, "https://example.com/api/offers/validate", {
    offerCode: "SPIN10AB12", orderTotal: 1800, shopId: "A", currency: "INR",
  })
  assert.equal((await preview()).status, 200)
  assert.equal((await postOrder(capturedBody())).status, 200)
  assert.equal((await preview()).status, 400)
  assert.equal((await postOrder(capturedBody())).status, 400)
})
