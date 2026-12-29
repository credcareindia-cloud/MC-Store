import { register } from "node:module"

register("./helpers/checkout-loader.mjs", import.meta.url)

import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"

process.env.JWT_SECRET = "dummy-test-secret-dummy-test-secret-1234"
process.env.RAZORPAY_KEY_ID = "rzp_test_dummy"
process.env.RAZORPAY_KEY_SECRET = "dummy_razorpay_secret"

let dbMock: any, headersMock: any, ordersRoute: any

test.before(async () => {
  dbMock = await import("./mocks/checkout-database.mock.ts")
  headersMock = await import("./mocks/checkout-headers.mock.ts")
  ordersRoute = await import("../app/api/orders/route.ts")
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


let cntrl: any
test.beforeEach(() => {
  seed()
  dbMock.transactionClients.length = 0
  cntrl = dbMock.numbering
  Object.assign(cntrl, { enabled: true, barrier: 0, arrived: 0, waiters: [], forceCollisions: 0, conflicts: 0, fault: null })
})
test.afterEach(() => {
  Object.assign(cntrl, { enabled: false, barrier: 0, arrived: 0, waiters: [], forceCollisions: 0, conflicts: 0, fault: null })
})

test("concurrent paid checkouts get distinct order numbers and both return 200", async () => {
  cntrl.barrier = 2
  const results = await Promise.all([postOrder(onlineBody("NUM1")), postOrder(onlineBody("NUM2"))])
  assert.deepEqual(results.map((r) => r.status), [200, 200])
  assert.deepEqual(results.map((r) => r.json.orderNumber).sort(), ["MC-10001", "MC-10002"])
  assert.equal(cntrl.conflicts, 1)
  assert.equal(dbMock.db.orders.length, 2)
  assert.equal(dbMock.db.orderItems.length, 2)
  const retried: any = dbMock.transactionClients.find((c: any) =>
    c.statements.some((s: any) => s.text === "ROLLBACK TO SAVEPOINT order_number_insert"))
  assert.ok(retried)
  assert.equal(retried.status, "committed")
  const numbers = retried.statements.filter((s: any) => s.text.startsWith("SELECT order_number"))
  assert.equal(numbers.length, 2)
  for (const c of dbMock.transactionClients) {
    assert.deepEqual(c.statements.slice(0, 2).map((s: any) => s.text), [
      "SET LOCAL lock_timeout = '5s'",
      "SET LOCAL statement_timeout = '15s'",
    ])
  }
})

for (const [name, match, code] of [
  ["lock", "pg_advisory_xact_lock", "55P03"],
  ["statement", "SELECT order_number", "57014"],
  ["statement during item insert", "INSERT INTO order_items", "57014"],
] as const) {
  test(name + " timeout rolls back the order and returns 503", async () => {
    cntrl.fault = { match, code }
    const result = await postOrder(onlineBody("TIMEOUT"))
    assert.equal(result.status, 503)
    assert.deepEqual(result.json, { error: "The order could not be completed right now. Please try again shortly." })
    assert.equal(dbMock.db.orders.length, 0)
    assert.equal(dbMock.db.orderItems.length, 0)
    assert.equal(dbMock.transactionClients[0].status, "rolled back")
    cntrl.fault = null
    assert.equal((await postOrder(onlineBody("TIMEOUT"))).status, 200)
  })
}

test("other unique violations are not retried as order number collisions", async () => {
  cntrl.fault = { match: "INSERT INTO orders (", code: "23505", constraint: "orders_razorpay_payment_id_uidx" }
  const result = await postOrder(onlineBody("OTHERUNIQUE"))
  assert.equal(result.status, 409)
  assert.equal(dbMock.transactionClients[0].statements.filter((s: any) => s.text.startsWith("INSERT INTO orders (")).length, 1)

  cntrl.fault = { match: "INSERT INTO orders (", code: "23505", constraint: "orders_other_key" }
  assert.equal((await postOrder(onlineBody("OTHERUNIQUE2"))).status, 500)
  assert.equal(dbMock.db.orders.length, 0)
})

test("repeated order number collisions stop after a bounded number of attempts", async () => {
  cntrl.forceCollisions = 100
  const result = await postOrder(onlineBody("EXHAUST"))
  assert.equal(result.status, 503)
  assert.equal(cntrl.conflicts, 10)
  assert.equal(dbMock.db.orders.length, 0)
})
