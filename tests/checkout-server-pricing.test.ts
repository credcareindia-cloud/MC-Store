import { register } from "node:module"

register("./helpers/checkout-loader.mjs", import.meta.url)

import test from "node:test"
import assert from "node:assert/strict"
import crypto from "node:crypto"

process.env.JWT_SECRET = "dummy-test-secret-dummy-test-secret-1234"
process.env.RAZORPAY_KEY_ID = "rzp_test_dummy"
process.env.RAZORPAY_KEY_SECRET = "dummy_razorpay_secret"

let dbMock: any, headersMock: any, ordersRoute: any, createOrderRoute: any, pricing: any, SignJWT: any, razorpayCalls: any[]
test.before(async () => {
  dbMock = await import("./mocks/checkout-database.mock.ts")
  headersMock = await import("./mocks/checkout-headers.mock.ts")
  ordersRoute = await import("../app/api/orders/route.ts")
  createOrderRoute = await import("../app/api/payment/create-order/route.ts")
  pricing = await import("../lib/pricing/checkout-total.ts")
  ;({ SignJWT } = await import("jose"))
  ;({ razorpayCalls } = await import("./mocks/checkout-razorpay.mock.ts"))
})


function seedCatalog() {
  dbMock.resetDb()
  const db = dbMock.db
  // Product 42: variant 5 sells at INR 900 (mrp 1200). AED selling price = 900 / 22.5 = 40.
  dbMock.db.products.push({ id: 42, price: 900, category_id: 3, shop_category: "Both" })
  dbMock.db.variants.push({ id: 5, product_id: 42, price: 900, mrp: 1200, status: "active" })
  // Product 43 has no variants; product price INR 450.
  dbMock.db.products.push({ id: 43, price: 450, category_id: 4, shop_category: "Both" })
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
    items: [{ menuItemId: 42, variantId: 5, menuItemName: "Helmet", quantity: 2, unitPrice: "900" }],
    ...overrides,
  }
}

async function postOrder(body: Record<string, unknown>) {
  const res = await ordersRoute.POST(
    new Request("https://example.com/api/orders", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
  )
  return { status: res.status, json: await res.json() }
}


const razorpayRecords: { orders: Record<string, any>; payments: Record<string, any> } = { orders: {}, payments: {} }

;(globalThis as any).fetch = async (url: string, init?: any) => {
  const u = String(url)
  if (u.startsWith("https://api.razorpay.com/v1/")) {
    const key = u.replace("https://api.razorpay.com/v1/", "")
    const [kind, id] = key.split("/")
    const rec = kind === "orders" ? razorpayRecords.orders[id] : razorpayRecords.payments[id]
    return new Response(JSON.stringify(rec ?? { error: "not found" }), { status: rec ? 200 : 404 })
  }
  throw new Error("Unexpected fetch " + u)
}

async function postPayment(body: Record<string, unknown>) {
  razorpayCalls.length = 0
  const res = await createOrderRoute.POST(
    new Request("https://example.com/api/payment/create-order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }) as any
  )
  return { status: res.status, json: await res.json() }
}

async function loginAs(userId: number, email: string) {
  const token = await new SignJWT({ userId, email })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(process.env.JWT_SECRET))
  headersMock.setAuthToken(token)
}

test("order uses the database price when the request sends a different unit price", async () => {
  seedCatalog()
  headersMock.setAuthToken(undefined)
  const result = await postOrder(orderBody({ items: [{ menuItemId: 42, variantId: 5, quantity: 2, unitPrice: "1" }] }))
  assert.equal(result.status, 409)
  assert.equal(result.json.error, "Prices have changed, please refresh")
  assert.equal(dbMock.db.orders.length, 0)

  // When no unit price is sent, the stored line uses the database price.
  const ok = await postOrder(orderBody({ items: [{ menuItemId: 42, variantId: 5, quantity: 2 }] }))
  assert.equal(ok.status, 200)
  assert.equal(dbMock.db.orderItems.length, 1)
  assert.equal(Number(dbMock.db.orderItems[0].params[6]), 900)
  assert.equal(Number(dbMock.db.orderItems[0].params[8]), 1800)
})

test("order with a different total is rejected with 409", async () => {
  seedCatalog()
  // 2 x 900 = 1800, delivery in Kerala for INR below 10000 = 70, total 1870.
  const result = await postOrder(orderBody({ totalAmount: 10 }))
  assert.equal(result.status, 409)
  assert.equal(result.json.error, "Prices have changed, please refresh")
  assert.equal(dbMock.db.orders.length, 0)

  const ok = await postOrder(orderBody({ totalAmount: 1870 }))
  assert.equal(ok.status, 200)
  assert.equal(Number(ok.json.totalAmount), 1870)
})

test("order ignores a discount amount sent without a coupon", async () => {
  seedCatalog()
  const result = await postOrder(orderBody({ discountAmount: 1500 }))
  assert.equal(result.status, 409)
  assert.equal(dbMock.db.orders.length, 0)
})

test("payment order uses the server-calculated amount", async () => {
  seedCatalog()
  headersMock.setAuthToken(undefined)
  const result = await postPayment({
    amount: 1,
    currency: "INR",
    receipt: "order_123456",
    orderType: "delivery",
    deliveryState: "Kerala",
    items: [{ menuItemId: 42, variantId: 5, quantity: 2 }],
  })
  assert.equal(result.status, 200)
  assert.equal(razorpayCalls.length, 1)
  assert.equal(razorpayCalls[0].amount, 187000)
  assert.equal(result.json.amount, 187000)
})

test("payment order without cart lines is rejected", async () => {
  seedCatalog()
  const result = await postPayment({ amount: 1, currency: "INR", receipt: "order_123456" })
  assert.equal(result.status, 400)
  assert.equal(razorpayCalls.length, 0)
})

test("AED prices use the storefront conversion and rounding", async () => {
  seedCatalog()
  dbMock.db.variants.push({ id: 6, product_id: 42, price: 1000, mrp: 1000, status: "active" })
  // 1000 / 22.5 = 44.444... -> 44.44
  const totals = await pricing.calculateCheckoutTotals(
    { currency: "AED", orderType: "takeaway", items: [{ menuItemId: 42, variantId: 6, quantity: 3 }] },
    null
  )
  assert.equal(totals.lines[0].unitPrice, 44.44)
  assert.equal(totals.subtotal, 133.32)
  assert.equal(totals.deliveryFee, 10)
  assert.equal(totals.total, 143.32)

  // Product without variants: 450 / 22.5 = 20 AED, delivery for AED subtotal under 50 is 20.
  const withDelivery = await pricing.calculateCheckoutTotals(
    { currency: "AED", orderType: "delivery", items: [{ menuItemId: 43, quantity: 1 }] },
    null
  )
  assert.equal(withDelivery.subtotal, 20)
  assert.equal(withDelivery.deliveryFee, 20)
  assert.equal(withDelivery.total, 40)
})

test("a price difference within 0.01 is accepted", async () => {
  seedCatalog()
  const ok = await postOrder(orderBody({ items: [{ menuItemId: 42, variantId: 5, quantity: 2, unitPrice: "900.01" }], totalAmount: 1870.01 }))
  assert.equal(ok.status, 200)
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

test("a valid coupon gives the correct total", async () => {
  seedCatalog()
  seedOffer()
  // Subtotal 1800, 10% = 180, delivery 70, total 1690.
  const result = await postOrder(orderBody({ couponCode: "SPIN10AB12", couponType: "offer", discountAmount: 180, totalAmount: 1690 }))
  assert.equal(result.status, 200)
  assert.equal(Number(result.json.totalAmount), 1690)
  const inserted = dbMock.db.orders[0].params
  assert.equal(Number(inserted[18]), 180)
  assert.equal(inserted[21], "SPIN10AB12")
})

test("an unknown coupon is rejected", async () => {
  seedCatalog()
  seedOffer()
  const result = await postOrder(orderBody({ couponCode: "NOPE123" }))
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
})

test("an expired welcome coupon is rejected", async () => {
  seedCatalog()
  await loginAs(7, "shopper@example.com")
  dbMock.db.welcomeCoupons.push({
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
    valid_from: "2020-01-01",
    valid_to: "2021-01-01",
  })
  const result = await postOrder(orderBody({ couponCode: "WELCOME50", couponType: "welcome" }))
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
  headersMock.setAuthToken(undefined)
})

test("a valid welcome coupon gives the correct total", async () => {
  seedCatalog()
  await loginAs(7, "shopper@example.com")
  dbMock.db.welcomeCoupons.push({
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
  const result = await postOrder(orderBody({ couponCode: "welcome50", couponType: "welcome" }))
  assert.equal(result.status, 200)
  assert.equal(Number(result.json.totalAmount), 1820)
  headersMock.setAuthToken(undefined)
})

test("a coupon over its usage limit is rejected", async () => {
  seedCatalog()
  await loginAs(7, "shopper@example.com")
  seedOffer({ usage_limit_per_user: 1 })
  dbMock.db.offerUsage.push({ offer_id: 11, user_id: "7", usage_count: 1 })
  const result = await postOrder(orderBody({ couponCode: "SPIN10AB12", couponType: "offer" }))
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
  headersMock.setAuthToken(undefined)
})

test("a coupon below its minimum order value is rejected", async () => {
  seedCatalog()
  seedOffer({ minimum_order_value_inr: 5000 })
  const result = await postOrder(orderBody({ couponCode: "SPIN10AB12", couponType: "offer" }))
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
})

function sign(orderId: string, paymentId: string) {
  return crypto.createHmac("sha256", process.env.RAZORPAY_KEY_SECRET!).update(orderId + "|" + paymentId).digest("hex")
}

test("online order is recorded when the paid amount equals the server total", async () => {
  seedCatalog()
  razorpayRecords.orders["order_PAID1"] = { id: "order_PAID1", amount: 187000, currency: "INR" }
  razorpayRecords.payments["pay_PAID1"] = { id: "pay_PAID1", order_id: "order_PAID1", amount: 187000, currency: "INR", status: "captured" }
  const result = await postOrder(orderBody({
    paymentMethod: "upi",
    paymentId: "pay_PAID1",
    razorpayOrderId: "order_PAID1",
    razorpayPaymentId: "pay_PAID1",
    razorpaySignature: sign("order_PAID1", "pay_PAID1"),
  }))
  assert.equal(result.status, 200)
  assert.equal(result.json.paymentStatus, "paid")
})

test("online order is rejected when the paid amount is lower than the server total", async () => {
  seedCatalog()
  razorpayRecords.orders["order_LOW1"] = { id: "order_LOW1", amount: 100, currency: "INR" }
  razorpayRecords.payments["pay_LOW1"] = { id: "pay_LOW1", order_id: "order_LOW1", amount: 100, currency: "INR", status: "captured" }
  const result = await postOrder(orderBody({
    paymentMethod: "upi",
    paymentId: "pay_LOW1",
    razorpayOrderId: "order_LOW1",
    razorpayPaymentId: "pay_LOW1",
    razorpaySignature: sign("order_LOW1", "pay_LOW1"),
  }))
  assert.equal(result.status, 409)
  assert.equal(dbMock.db.orders.length, 0)
})

test("online order is rejected when the payment belongs to another payment order", async () => {
  seedCatalog()
  razorpayRecords.orders["order_OTHER"] = { id: "order_OTHER", amount: 187000, currency: "INR" }
  razorpayRecords.payments["pay_OTHER"] = { id: "pay_OTHER", order_id: "order_SOMETHING", amount: 187000, currency: "INR", status: "captured" }
  const result = await postOrder(orderBody({
    paymentMethod: "upi",
    paymentId: "pay_OTHER",
    razorpayOrderId: "order_OTHER",
    razorpayPaymentId: "pay_OTHER",
    razorpaySignature: sign("order_OTHER", "pay_OTHER"),
  }))
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
})

test("invalid quantities are rejected", async () => {
  seedCatalog()
  const result = await postOrder(orderBody({ items: [{ menuItemId: 42, variantId: 5, quantity: -2 }] }))
  assert.equal(result.status, 400)
  assert.equal(dbMock.db.orders.length, 0)
})
