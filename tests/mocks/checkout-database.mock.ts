import { AsyncLocalStorage } from "node:async_hooks"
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
  enforceUniquePaymentId: boolean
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
  enforceUniquePaymentId: false,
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
  db.enforceUniquePaymentId = false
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

let orderInsertBarrier: { expected: number; arrived: number; promise: Promise<void>; release: () => void } | null = null

// Holds parallel requests after their initial checks so they reach the transaction together.
export function setOrderInsertBarrier(expected: number | null): void {
  if (expected === null) {
    orderInsertBarrier = null
    return
  }
  let release!: () => void
  const promise = new Promise<void>((resolve) => { release = resolve })
  orderInsertBarrier = { expected, arrived: 0, promise, release }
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
  if (/FROM offers WHERE id = \$1 FOR UPDATE/i.test(t)) {
    await acquireLock("offer:" + String(params[0]))
    return db.offers.filter((o) => Number(o.id) === Number(params[0]))
  }
  if (/pg_advisory_xact_lock/i.test(t)) {
    await acquireLock("advisory:" + String(params[0]) + ":" + String(params[1]))
    return []
  }
  if (/COALESCE\(offer_usage\.user_id, LOWER\(BTRIM\(offer_usage\.user_email\)\)\)/i.test(t)) {
    const rows = db.offerUsage.filter((u) => Number(u.offer_id) === Number(params[0]))
    const identity = (u: Row) => u.user_id != null
      ? String(u.user_id)
      : (u.user_email != null ? String(u.user_email).trim().toLowerCase() : null)
    const shared = t.includes("FROM users linked_user")
    const own = params[1] == null ? [] : rows.filter((u) => {
      const id = identity(u)
      if (id === String(params[1])) return true
      if (!shared || params[2] == null) return false
      if (id === String(params[2])) return true
      return db.users.some((user) =>
        u.user_id != null && String(user.id) === String(u.user_id) &&
        user.email != null && String(user.email).trim().toLowerCase() === String(params[2])
      )
    })
    const sum = (list: Row[]) => list.reduce((n, u) => n + Number(u.usage_count ?? 0), 0)
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (/AS total_usage/i.test(t)) return [{ total_usage: sum(rows), user_usage: sum(own) }]
    if (/^SELECT id FROM offer_usage/i.test(t)) return own.slice(0, 1).map((u) => ({ id: u.id }))
    return [{ usage_count: sum(own) }]
  }
  if (/to_regclass\('public\.offer_usage_orders'\)/i.test(t)) return [{ present: db.ledgerEnabled }]
  if (/INSERT INTO offer_usage_orders/i.test(t)) {
    const dup = db.ledger.find((l) => Number(l.order_id) === Number(params[0]) && l.coupon_kind === params[1] && Number(l.coupon_ref_id) === Number(params[2]))
    if (dup) return []
    const ledgerRow = { order_id: params[0], coupon_kind: params[1], coupon_ref_id: params[2] }
    db.ledger.push(ledgerRow)
    txContext.getStore()?.added.ledger.push(ledgerRow)
    return [{ order_id: params[0] }]
  }
  if (/^SELECT id FROM offer_usage/i.test(t) && /LOWER\(user_email\)/i.test(t)) {
    return db.offerUsage
      .filter((u) => Number(u.offer_id) === Number(params[0]) && u.user_email != null && String(u.user_email).toLowerCase() === String(params[1]))
      .slice(0, 1)
      .map((u) => ({ id: u.id }))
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
      rememberChange(row)
      row.usage_count = Number(row.usage_count ?? 0) + 1
      row.order_id = params[1]
      if (params.length > 2) row.user_id = params[2]
    }
    return []
  }
  if (/INSERT INTO offer_usage/i.test(t)) {
    const usageRow = { id: db.offerUsage.length + 1, offer_id: params[0], user_id: params[1], user_email: params[2], order_id: params[3], usage_count: 1 }
    db.offerUsage.push(usageRow)
    txContext.getStore()?.added.offerUsage.push(usageRow)
    return []
  }
  if (/^UPDATE welcome_coupons_used/i.test(t)) {
    const rows = db.welcomeUsed.filter((u) => Number(u.user_id) === Number(params[0]) && Number(u.welcome_coupon_id) === Number(params[1]))
    for (const row of rows) row.is_redeemed = true
    return rows.map((u) => ({ id: u.id ?? 1 }))
  }
  if (/INSERT INTO welcome_coupons_used/i.test(t)) {
    const row = db.welcomeUsed.find((u) => Number(u.user_id) === Number(params[0]) && Number(u.welcome_coupon_id) === Number(params[1]))
    if (row) {
      if (row.is_redeemed !== false) return []
      rememberChange(row)
      row.is_redeemed = true
      return [{ id: row.id ?? 1 }]
    }
    const welcomeRow = { id: db.welcomeUsed.length + 1, user_id: params[0], welcome_coupon_id: params[1], is_redeemed: true }
    db.welcomeUsed.push(welcomeRow)
    txContext.getStore()?.added.welcomeUsed.push(welcomeRow)
    return [{ id: welcomeRow.id }]
  }
  if (/FROM offers/i.test(t)) return db.offers
  if (/FROM offer_usage/i.test(t) && /SUM\(usage_count\)/i.test(t) && /LOWER\(user_email\)/i.test(t)) {
    const rows = db.offerUsage.filter((u) => Number(u.offer_id) === Number(params[0]) && (
      (params[1] != null && String(u.user_email ?? "").toLowerCase() === String(params[1])) ||
      (params[3] != null && String(u.user_id) === String(params[3]))
    ))
    return [{ usage_count: rows.reduce((n, u) => n + Number(u.usage_count ?? 0), 0) }]
  }
  if (/FROM offer_usage/i.test(t) && /SUM\(usage_count\)/i.test(t) && /user_id = /i.test(t)) {
    const rows = db.offerUsage.filter((u) => Number(u.offer_id) === Number(params[0]) && String(u.user_id) === String(params[1]))
    return [{ usage_count: rows.reduce((n, u) => n + Number(u.usage_count ?? 0), 0) }]
  }
  if (/FROM offer_usage/i.test(t) && /SUM\(usage_count\)/i.test(t)) {
    const rows = db.offerUsage.filter((u) => Number(u.offer_id) === Number(params[0]))
    return [{ total_usage: rows.reduce((n, u) => n + Number(u.usage_count ?? 0), 0) }]
  }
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
  if (/FROM users WHERE id = \$/i.test(t)) {
    return db.users.filter((u) => Number(u.id) === Number(params[0])).slice(0, 1)
  }
  if (/FROM users WHERE/i.test(t)) {
    return db.users.filter((u) => params.some((p) => String(p) === String(u.id) || String(p) === String(u.email) || String(p) === String(u.clerk_id))).slice(0, 1)
  }
  if (/COUNT\(\*\)::int AS order_count FROM orders/i.test(t)) {
    return [{ order_count: db.orders.filter((o) => String(o.user_id) === String(params[0]) || String(o.clerk_user_id) === String(params[1])).length }]
  }
  if (/SELECT order_number FROM orders/i.test(t)) return []
  if (/FROM orders/i.test(t) && /razorpay_payment_id = \$1 OR \(payment_method = 'upi' AND payment_id = \$2\)/i.test(t)) {
    return db.orders
      .filter((o) => (o.razorpay_payment_id != null && o.razorpay_payment_id === params[0]) || (o.payment_method === 'upi' && o.payment_id != null && o.payment_id === params[1]))
      .map((o) => ({ id: o.id }))
  }
  if (/INSERT INTO orders/i.test(t)) {
    if (orderInsertBarrier) {
      const barrier = orderInsertBarrier
      barrier.arrived++
      if (barrier.arrived >= barrier.expected) barrier.release()
      await barrier.promise
    }
    // Mock ids stay unique when parallel transactions insert orders.
    const id = Math.max(0, ...db.orders.map((o) => Number(o.id) || 0)) + 1
    const rzp = params[11] ?? null
    if (!db.enforceUniquePaymentId && rzp != null && !orderInsertBarrier) {
      // Give parallel requests a chance to overlap even without a unique index.
      await new Promise((resolve) => setTimeout(resolve, 5))
    }
    if (db.enforceUniquePaymentId && rzp != null) {
      // Simulate the check-then-insert race: yield so parallel requests both pass the reuse check.
      await new Promise((resolve) => setTimeout(resolve, 20))
      if (db.orders.some((o) => o.razorpay_payment_id === rzp)) {
        const err: any = new Error("duplicate key value violates unique constraint")
        err.code = "23505"
        err.constraint = "orders_razorpay_payment_id_uidx"
        throw err
      }
    }
    const row = { id, order_number: params[0], params, payment_id: params[8] ?? null, payment_method: params[7], razorpay_payment_id: rzp, payment_status: params[9] }
    db.orders.push(row)
    txContext.getStore()?.added.orders.push(row)
    return [{ id, order_number: "MC-" + (10000 + id) }]
  }
  if (/INSERT INTO order_items/i.test(t)) {
    if (db.failItemInsert) throw new Error("mock item insert failure")
    const itemRow = { params }
    db.orderItems.push(itemRow)
    txContext.getStore()?.added.orderItems.push(itemRow)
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

// Transaction stand-in: on failure removes only the rows this transaction added,
// so rows committed by a concurrent transaction are kept.
type Added = { orders: Row[]; orderItems: Row[]; offerUsage: Row[]; welcomeUsed: Row[]; ledger: Row[] }
const txContext = new AsyncLocalStorage<{ added: Added; locks: Map<string, () => void>; changed: Map<Row, Row> }>()

function rememberChange(row: Row): void {
  const ctx = txContext.getStore()
  if (ctx && !ctx.changed.has(row)) ctx.changed.set(row, { ...row })
}
const lockQueues = new Map<string, Promise<void>>()

async function acquireLock(key: string): Promise<void> {
  const ctx = txContext.getStore()
  if (!ctx) throw new Error("Lock requested outside a transaction: " + key)
  if (ctx.locks.has(key)) return
  const previous = lockQueues.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  const tail = previous.then(() => current)
  lockQueues.set(key, tail)
  await previous
  ctx.locks.set(key, () => {
    release()
    if (lockQueues.get(key) === tail) lockQueues.delete(key)
  })
}

type MockClient = { id: number; statements: { text: string; params: unknown[] }[]; status: string }
export const transactionClients: MockClient[] = []
let clientSequence = 0

export async function withTransaction<T>(fn: (client: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<T>): Promise<T> {
  const added: Added = { orders: [], orderItems: [], offerUsage: [], welcomeUsed: [], ledger: [] }
  const locks = new Map<string, () => void>()
  const changed = new Map<Row, Row>()
  const client: MockClient = { id: ++clientSequence, statements: [], status: "active" }
  transactionClients.push(client)
  try {
    const result = await txContext.run({ added, locks, changed }, () =>
      fn({ query: async (text: string, params: unknown[] = []) => {
        client.statements.push({ text: text.replace(/\s+/g, " ").trim(), params })
        return { rows: await runText(text, params) }
      } })
    )
    client.status = "committed"
    return result
  } catch (err) {
    client.status = "rolled back"
    db.orders = db.orders.filter((r) => !added.orders.includes(r))
    db.orderItems = db.orderItems.filter((r) => !added.orderItems.includes(r))
    db.ledger = db.ledger.filter((r) => !added.ledger.includes(r))
    db.offerUsage = db.offerUsage.filter((r) => !added.offerUsage.includes(r))
    db.welcomeUsed = db.welcomeUsed.filter((r) => !added.welcomeUsed.includes(r))
    for (const [row, before] of changed) Object.assign(row, before)
    throw err
  } finally {
    for (const release of locks.values()) release()
    locks.clear()
  }
}
