import { register } from "node:module"

register("./helpers/checkout-loader.mjs", import.meta.url)

import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"

process.env.JWT_SECRET = "dummy-test-secret-dummy-test-secret-1234"
process.env.RAZORPAY_KEY_ID = "rzp_test_dummy"
process.env.RAZORPAY_KEY_SECRET = "dummy_razorpay_secret"

let dbMock: any, headersMock: any, ordersRoute: any, pricing: any

test.before(async () => {
  dbMock = await import("./mocks/checkout-database.mock.ts")
  headersMock = await import("./mocks/checkout-headers.mock.ts")
  ordersRoute = await import("../app/api/orders/route.ts")
  pricing = await import("../lib/pricing/checkout-total.ts")
})

const razorpayRecords: { orders: Record<string, any>; payments: Record<string, any> } = { orders: {}, payments: {} }
let razorpayMode: "ok" | "error" | "timeout" = "ok"
let razorpayCalls = 0
;(globalThis as any).fetch = async (url: string) => {
  const u = String(url)
  if (u.startsWith("https://api.razorpay.com/v1/")) {
    razorpayCalls++
    if (razorpayMode === "error") return new Response("{}", { status: 500 })
    if (razorpayMode === "timeout") {
      const err: any = new Error("The operation was aborted due to timeout")
      err.name = "TimeoutError"
      throw err
    }
    const [kind, id] = u.replace("https://api.razorpay.com/v1/", "").split("/")
    const rec = kind === "orders" ? razorpayRecords.orders[id] : razorpayRecords.payments[id]
    return new Response(JSON.stringify(rec ?? { error: "not found" }), { status: rec ? 200 : 404 })
  }
  throw new Error("Unexpected fetch " + u)
}

function seed() {
  dbMock.resetDb()
  razorpayMode = "ok"
  razorpayCalls = 0
  headersMock.setAuthToken(undefined)
  const db = dbMock.db
  db.products.push({ id: 42, price: 900, category_id: 3, shop_category: "Both" })
  db.variants.push({ id: 5, product_id: 42, price: 900, mrp: 1200, status: "active" })
  db.variants.push({ id: 6, product_id: 42, price: 800, mrp: 1200, status: "active" })
}

function sign(orderId: string, paymentId: string) {
  return crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!).update(orderId + "|" + paymentId).digest("hex")
}

function onlineBody(suffix: string, overrides: Record<string, unknown> = {}) {
  const orderId = "order_" + suffix
  const paymentId = "pay_" + suffix
  razorpayRecords.orders[orderId] = { id: orderId, amount: 187000, currency: "INR" }
  razorpayRecords.payments[paymentId] = { id: paymentId, order_id: orderId, amount: 187000, currency: "INR", status: "captured" }
  return {
    customerName: "Test Shopper",
    customerPhone: "9999999999",
    customerEmail: "shopper@example.com",
    orderType: "delivery",
    paymentMethod: "upi",
    deliveryState: "Kerala",
    currency: "INR",
    paymentId,
    razorpayOrderId: orderId,
    razorpayPaymentId: paymentId,
    razorpaySignature: sign(orderId, paymentId),
    items: [{ menuItemId: 42, variantId: 5, quantity: 2 }],
    ...overrides,
  }
}

async function postOrder(body: Record<string, unknown>) {
  const res = await ordersRoute.POST(
    new Request("https://example.com/api/orders", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })
  )
  return { status: res.status, json: await res.json() }
}

test("payment id is stored in razorpay_payment_id when only paymentId is sent", async () => {
  seed()
  const body = onlineBody("ONLYPID1")
  delete (body as any).razorpayPaymentId
  const first = await postOrder(body)
  assert.equal(first.status, 200)
  assert.equal(dbMock.db.orders[0].razorpay_payment_id, "pay_ONLYPID1")
  assert.equal(dbMock.db.orders[0].payment_id, "pay_ONLYPID1")
  assert.equal(dbMock.db.orders[0].payment_status, "paid")

  const second = await postOrder(onlineBody("ONLYPID1"))
  assert.equal(second.status, 409)
  assert.equal(dbMock.db.orders.length, 1)
})

test("payment id reuse is detected against an older row that only has payment_id", async () => {
  seed()
  dbMock.db.orders.push({ id: 99, payment_method: "upi", payment_id: "pay_LEGACY1", razorpay_payment_id: null })
  const result = await postOrder(onlineBody("LEGACY1"))
  assert.equal(result.status, 409)
  assert.equal(dbMock.db.orders.length, 1)
})

test("two parallel requests with the same payment id create only one order", async () => {
  seed()
  dbMock.db.enforceUniquePaymentId = true
  const [a, b] = await Promise.all([postOrder(onlineBody("RACE1")), postOrder(onlineBody("RACE1"))])
  const statuses = [a.status, b.status].sort()
  assert.deepEqual(statuses, [200, 409])
  assert.equal(dbMock.db.orders.length, 1)
})

test("a unique violation on the payment id index returns 409", async () => {
  seed()
  dbMock.db.enforceUniquePaymentId = true
  // Pre-existing row that the reuse check would not see is simulated by inserting directly after the check.
  const original = dbMock.db.orders
  dbMock.db.orders = new Proxy(original, {
    get(target, prop, receiver) {
      if (prop === "some") return () => true
      return Reflect.get(target, prop, receiver)
    },
  })
  const result = await postOrder(onlineBody("UNIQ1"))
  dbMock.db.orders = original
  assert.equal(result.status, 409)
  assert.equal(result.json.error, "This payment has already been used for an order")
  assert.equal(result.json.details, undefined)
})

test("Razorpay API errors fail closed and do not create a paid order", async () => {
  seed()
  razorpayMode = "error"
  const result = await postOrder(onlineBody("ERR1"))
  assert.equal(result.status, 502)
  assert.equal(dbMock.db.orders.length, 0)
})

test("Razorpay API timeouts fail closed and do not create a paid order", async () => {
  seed()
  razorpayMode = "timeout"
  const result = await postOrder(onlineBody("TIME1"))
  assert.equal(result.status, 502)
  assert.equal(dbMock.db.orders.length, 0)
})

test("an authorized but uncaptured payment is not accepted as paid", async () => {
  seed()
  const body = onlineBody("AUTH1")
  razorpayRecords.payments["pay_AUTH1"].status = "authorized"
  const result = await postOrder(body)
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
})

test("non-online payment methods stay pending and skip Razorpay", async () => {
  for (const method of ["prepaid", "bank_transfer"]) {
    seed()
    const result = await postOrder({
      customerName: "Test Shopper",
      customerPhone: "9999999999",
      orderType: "delivery",
      paymentMethod: method,
      deliveryState: "Kerala",
      currency: "INR",
      paymentId: "pay_IGNORED1",
      items: [{ menuItemId: 42, variantId: 5, quantity: 2 }],
    })
    assert.equal(result.status, 200)
    assert.equal(result.json.paymentStatus, "pending")
    assert.equal(dbMock.db.orders[0].payment_status, "pending")
    assert.equal(razorpayCalls, 0)
  }
})

test("delivery uses the same rules for every order type", async () => {
  seed()
  const base = { currency: "INR", deliveryState: "Kerala", items: [{ menuItemId: 42, variantId: 5, quantity: 1 }] }
  assert.equal((await pricing.calculateCheckoutTotals({ ...base, orderType: "delivery" }, null)).deliveryFee, 70)
  assert.equal((await pricing.calculateCheckoutTotals({ ...base, orderType: undefined }, null)).deliveryFee, 70)
  assert.equal((await pricing.calculateCheckoutTotals({ ...base, orderType: "dine-in" }, null)).deliveryFee, 70)
  assert.equal((await pricing.calculateCheckoutTotals({ ...base, orderType: "pickup" }, null)).deliveryFee, 70)
  assert.equal((await pricing.calculateCheckoutTotals({ ...base, orderType: "takeaway" }, null)).deliveryFee, 70)
})

test("order items store the variant that was priced", async () => {
  seed()
  const result = await postOrder({
    customerName: "Test Shopper",
    customerPhone: "9999999999",
    orderType: "delivery",
    paymentMethod: "prepaid",
    deliveryState: "Kerala",
    currency: "INR",
    items: [{ menuItemId: 42, quantity: 1 }],
  })
  assert.equal(result.status, 200)
  // No variant sent: the first active variant (5) is priced and stored.
  assert.equal(Number(dbMock.db.orderItems[0].params[2]), 5)
  assert.equal(Number(dbMock.db.orderItems[0].params[6]), 900)
})

function seedOffer(extra: Record<string, unknown> = {}) {
  dbMock.db.offers.push({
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
    ...extra,
  })
}

test("guest coupon per-user limit is checked by checkout email", async () => {
  seed()
  seedOffer({ usage_limit_per_user: 1 })
  dbMock.db.offerUsage.push({ id: 1, offer_id: 11, user_id: null, user_email: "Guest@Example.com", usage_count: 1 })
  const result = await postOrder({
    customerName: "Guest",
    customerPhone: "9999999999",
    customerEmail: "guest@example.com",
    orderType: "delivery",
    paymentMethod: "prepaid",
    currency: "INR",
    couponCode: "SPIN10AB12",
    items: [{ menuItemId: 42, variantId: 5, quantity: 2 }],
  })
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
})

test("guest coupon total limit uses summed usage counts", async () => {
  seed()
  seedOffer({ total_usage_limit: 3 })
  dbMock.db.offerUsage.push({ id: 1, offer_id: 11, user_id: "1", user_email: "a@example.com", usage_count: 3 })
  const result = await postOrder({
    customerName: "Guest",
    customerPhone: "9999999999",
    orderType: "delivery",
    paymentMethod: "prepaid",
    currency: "INR",
    couponCode: "SPIN10AB12",
    items: [{ menuItemId: 42, variantId: 5, quantity: 2 }],
  })
  assert.equal(result.status, 400)
})

test("non-online orders do not store a Razorpay payment id or prevent a later online order", async () => {
  seed()
  const online = onlineBody("VICTIM")
  const prepaid = { ...online, paymentMethod: "prepaid", paymentId: "pay_VICTIM", razorpayPaymentId: "pay_VICTIM" }
  const noMethod: Record<string, unknown> = { ...prepaid }
  delete noMethod.paymentMethod

  assert.equal((await postOrder(prepaid)).status, 200)
  assert.equal((await postOrder(noMethod)).status, 200)
  assert.equal(dbMock.db.orders.length, 2)
  for (const order of dbMock.db.orders) {
    assert.equal(order.razorpay_payment_id, null)
    assert.equal(order.payment_status, "pending")
  }
  assert.equal(razorpayCalls, 0)

  const paid = await postOrder(online)
  assert.equal(paid.status, 200)
  assert.equal(dbMock.db.orders.length, 3)
  const saved = dbMock.db.orders[2]
  assert.equal(saved.razorpay_payment_id, "pay_VICTIM")
  assert.equal(saved.payment_id, "pay_VICTIM")
  assert.equal(saved.payment_status, "paid")

  assert.equal((await postOrder(online)).status, 409)
})

test("three concurrent submits of one payment id are serialised without a unique index", async () => {
  seed()
  dbMock.db.enforceUniquePaymentId = false
  const results = await Promise.all([
    postOrder(onlineBody("LOCK1")),
    postOrder(onlineBody("LOCK1")),
    postOrder(onlineBody("LOCK1")),
  ])
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409, 409])
  assert.equal(dbMock.db.orders.length, 1)
  assert.equal(dbMock.db.orders[0].payment_status, "paid")
})

test("payment lock, reuse check and order insert use the same transaction client", async () => {
  seed()
  dbMock.transactionClients.length = 0
  const results = await Promise.all([postOrder(onlineBody("LOCK2")), postOrder(onlineBody("LOCK3"))])
  assert.deepEqual(results.map((r) => r.status), [200, 200])
  assert.equal(dbMock.transactionClients.length, 2)
  for (const client of dbMock.transactionClients) {
    const texts: string[] = client.statements.map((s: any) => s.text)
    const lock = texts.findIndex((t) => t.includes("pg_advisory_xact_lock(hashtext($1))"))
    const check = texts.findIndex((t) => t.startsWith("SELECT id FROM orders WHERE razorpay_payment_id"))
    const insert = texts.findIndex((t) => t.includes("INSERT INTO orders ("))
    const item = texts.findIndex((t) => t.includes("INSERT INTO order_items"))
    assert.ok(lock >= 0 && lock < check && check < insert && insert < item, texts.join("\n"))
    assert.equal(client.statements[lock].params[0], client.statements[insert].params[11])
    assert.equal(client.status, "committed")
  }
})

test("a rejected duplicate payment rolls back and releases its lock", async () => {
  seed()
  dbMock.transactionClients.length = 0
  assert.equal((await postOrder(onlineBody("LOCK4"))).status, 200)
  assert.equal((await postOrder(onlineBody("LOCK4"))).status, 409)
  assert.equal((await postOrder(onlineBody("LOCK4"))).status, 409)
  assert.deepEqual(dbMock.transactionClients.map((c: any) => c.status), ["committed", "rolled back", "rolled back"])
})
