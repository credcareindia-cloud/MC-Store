// In-memory database stand-in for checkout pricing tests.
type Row = Record<string, any>

export const db: {
  products: Row[]
  variants: Row[]
  offers: Row[]
  offerUsage: Row[]
  welcomeCoupons: Row[]
  welcomeUsed: Row[]
  users: Row[]
  orders: Row[]
  orderItems: Row[]
  carts: Record<string, unknown>
  ledgerEnabled: boolean
  ledger: Row[]
  failItemInsert: boolean
} = {
  products: [],
  variants: [],
  offers: [],
  offerUsage: [],
  welcomeCoupons: [],
  welcomeUsed: [],
  users: [],
  orders: [],
  orderItems: [],
  carts: {},
  ledgerEnabled: false,
  ledger: [],
  failItemInsert: false,
}

export function resetDb() {
  db.products = []
  db.variants = []
  db.offers = []
  db.offerUsage = []
  db.welcomeCoupons = []
  db.welcomeUsed = []
  db.users = [{ id: 7, email: "shopper@example.com", clerk_id: null }]
  db.orders = []
  db.orderItems = []
  db.carts = {}
  db.ledgerEnabled = false
  db.ledger = []
  db.failItemInsert = false
}

function render(strings: TemplateStringsArray, values: unknown[]) {
  let text = ""
  const params: unknown[] = []
  for (let i = 0; i < strings.length; i++) {
    text += strings[i]
    if (i < values.length) {
      params.push(values[i])
      text += "$" + params.length
    }
  }
  return { text: text.replace(/\s+/g, " ").trim(), params }
}

async function runText(text: string, params: unknown[]): Promise<Row[]> {
  const t = text.replace(/\s+/g, " ").trim()
  if (/^(CREATE|ALTER)/i.test(t) || /information_schema/i.test(t)) {
    if (/information_schema\.tables/i.test(t)) return [{ exists: true }]
    if (/information_schema\.columns/i.test(t)) return [{ exists: true }]
    return []
  }
  if (/FROM product_variants pv JOIN products p/i.test(t)) {
    const v = db.variants.find((x) => Number(x.id) === Number(params[0]))
    if (!v) return []
    const p = db.products.find((x) => Number(x.id) === Number(v.product_id))
    return p ? [{ ...v, category_id: p.category_id, shop_category: p.shop_category }] : []
  }
  if (/FROM products p WHERE p\.id/i.test(t)) {
    return db.products.filter((x) => Number(x.id) === Number(params[0]))
  }
  if (/FROM product_variants pv WHERE pv\.product_id/i.test(t)) {
    return db.variants
      .filter((x) => Number(x.product_id) === Number(params[0]) && (x.status == null || x.status === "active"))
      .sort((a, b) => a.id - b.id)
      .slice(0, 1)
  }
  if (/live_stock/i.test(t)) return [{ live_stock: 999 }]
  if (/to_regclass\('public\.offer_usage_orders'\)/i.test(t)) return [{ present: db.ledgerEnabled }]
  if (/INSERT INTO offer_usage_orders/i.test(t)) {
    const dup = db.ledger.find((l) => Number(l.order_id) === Number(params[0]) && l.coupon_kind === params[1] && Number(l.coupon_ref_id) === Number(params[2]))
    if (dup) return []
    db.ledger.push({ order_id: params[0], coupon_kind: params[1], coupon_ref_id: params[2] })
    return [{ order_id: params[0] }]
  }
  if (/^SELECT id FROM offer_usage/i.test(t)) {
    return db.offerUsage
      .filter((u) => Number(u.offer_id) === Number(params[0]) && (String(u.user_id) === String(params[1]) || (params[2] != null && u.user_email === params[2])))
      .slice(0, 1)
      .map((u) => ({ id: u.id }))
  }
  if (/^UPDATE offer_usage SET usage_count/i.test(t)) {
    const row = db.offerUsage.find((u) => u.id === params[0])
    if (row) {
      row.usage_count = Number(row.usage_count ?? 0) + 1
      row.order_id = params[1]
    }
    return []
  }
  if (/INSERT INTO offer_usage/i.test(t)) {
    db.offerUsage.push({ id: db.offerUsage.length + 1, offer_id: params[0], user_id: params[1], user_email: params[2], order_id: params[3], usage_count: 1 })
    return []
  }
  if (/^UPDATE welcome_coupons_used/i.test(t)) {
    const rows = db.welcomeUsed.filter((u) => Number(u.user_id) === Number(params[0]) && Number(u.welcome_coupon_id) === Number(params[1]))
    for (const row of rows) row.is_redeemed = true
    return rows.map((u) => ({ id: u.id ?? 1 }))
  }
  if (/INSERT INTO welcome_coupons_used/i.test(t)) {
    const row = db.welcomeUsed.find((u) => Number(u.user_id) === Number(params[0]) && Number(u.welcome_coupon_id) === Number(params[1]))
    if (row) row.is_redeemed = true
    else db.welcomeUsed.push({ id: db.welcomeUsed.length + 1, user_id: params[0], welcome_coupon_id: params[1], is_redeemed: true })
    return []
  }
  if (/FROM offers/i.test(t)) return db.offers
  if (/FROM offer_usage/i.test(t) && /usage_count/i.test(t)) {
    return db.offerUsage.filter((u) => Number(u.offer_id) === Number(params[0]) && String(u.user_id) === String(params[1]))
  }
  if (/FROM offer_usage/i.test(t)) {
    return [{ total_usage: db.offerUsage.filter((u) => Number(u.offer_id) === Number(params[0])).length }]
  }
  if (/FROM welcome_coupons_used/i.test(t)) {
    return db.welcomeUsed.filter((u) => Number(u.user_id) === Number(params[0]) && Number(u.welcome_coupon_id) === Number(params[1]))
  }
  if (/FROM welcome_coupons/i.test(t)) {
    return db.welcomeCoupons.filter((c) => String(c.code).toUpperCase() === String(params[0]).toUpperCase() && c.is_active)
  }
  if (/FROM users WHERE/i.test(t)) {
    return db.users.filter((u) => params.some((p) => String(p) === String(u.id) || String(p) === String(u.email) || String(p) === String(u.clerk_id))).slice(0, 1)
  }
  if (/COUNT\(\*\)::int AS order_count FROM orders/i.test(t)) {
    return [{ order_count: db.orders.filter((o) => String(o.user_id) === String(params[0]) || String(o.clerk_user_id) === String(params[1])).length }]
  }
  if (/SELECT order_number FROM orders/i.test(t)) return []
  if (/SELECT id FROM orders WHERE razorpay_payment_id/i.test(t)) {
    return db.orders.filter((o) => o.razorpay_payment_id === params[0]).map((o) => ({ id: o.id }))
  }
  if (/INSERT INTO orders/i.test(t)) {
    const id = db.orders.length + 1
    const row = { id, order_number: params[0], params }
    db.orders.push(row)
    return [{ id, order_number: "MC-" + (10000 + id) }]
  }
  if (/INSERT INTO order_items/i.test(t)) {
    if (db.failItemInsert) throw new Error("mock item insert failure")
    db.orderItems.push({ params })
    return []
  }
  if (/FROM settings/i.test(t)) return []
  if (/FROM carts/i.test(t)) return []
  throw new Error("Unhandled mock query: " + t.slice(0, 160))
}

async function sqlTag(strings: TemplateStringsArray, ...values: unknown[]) {
  const { text, params } = render(strings, values)
  return runText(text, params)
}

export const sql = Object.assign(sqlTag, {
  query: async (text: string, params: unknown[] = []) => runText(text, params),
  unsafe: async (text: string, params: unknown[] = []) => runText(text, params),
})

export async function query<T = Row>(text: string, params: unknown[] = []): Promise<T[]> {
  return (await runText(text, params)) as T[]
}

// Transaction stand-in: snapshots mutable tables and restores them on error.
export async function withTransaction<T>(fn: (client: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<T>): Promise<T> {
  const snapshot = JSON.stringify({ orders: db.orders, orderItems: db.orderItems, offerUsage: db.offerUsage, welcomeUsed: db.welcomeUsed, ledger: db.ledger })
  try {
    return await fn({ query: async (text: string, params: unknown[] = []) => ({ rows: await runText(text, params) }) })
  } catch (err) {
    const snap = JSON.parse(snapshot)
    db.orders = snap.orders
    db.orderItems = snap.orderItems
    db.offerUsage = snap.offerUsage
    db.welcomeUsed = snap.welcomeUsed
    db.ledger = snap.ledger
    throw err
  }
}
