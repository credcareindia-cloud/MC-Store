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

async function runText(text: string, params: unknown[]): Promise<Row[]> {
  if (/pg_advisory_xact_lock/i.test(text)) {
    await acquirePaymentLock(String(params[0]))
    return []
  }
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
  if (/SELECT order_number FROM orders/i.test(t)) {
    if (!numbering.enabled) return []
    const rows = db.orders
      .filter((o) => typeof o.order_number === "string" && o.order_number.startsWith("MC-"))
      .sort((a, b) => Number(b.order_number.slice(3)) - Number(a.order_number.slice(3)))
    const result = rows.length ? [{ order_number: rows[0].order_number }] : []
    if (numbering.barrier > 0) {
      numbering.arrived++
      if (numbering.arrived <= numbering.barrier) {
        await new Promise<void>((resolve) => {
          numbering.waiters.push(resolve)
          if (numbering.waiters.length === numbering.barrier) {
            for (const release of numbering.waiters.splice(0)) release()
            numbering.barrier = 0
          }
        })
      }
    }
    return result
  }
  if (/FROM orders/i.test(t) && /razorpay_payment_id = \$1 OR \(payment_method = 'upi' AND payment_id = \$2\)/i.test(t)) {
    return db.orders
      .filter((o) => (o.razorpay_payment_id != null && o.razorpay_payment_id === params[0]) || (o.payment_method === 'upi' && o.payment_id != null && o.payment_id === params[1]))
      .map((o) => ({ id: o.id }))
  }
  if (/INSERT INTO orders/i.test(t)) {
    const id = db.orders.length + 1
    const rzp = params[11] ?? null
    if (!db.enforceUniquePaymentId && rzp != null) {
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
    if (numbering.enabled) {
      const forced = numbering.forceCollisions > 0
      if (forced) numbering.forceCollisions--
      if (forced || db.orders.some((o) => o.order_number === params[0])) {
        numbering.conflicts++
        const err: any = new Error("duplicate key value violates unique constraint")
        err.code = "23505"
        err.constraint = "orders_order_number_key"
        err.table = "orders"
        throw err
      }
    }
    const row = { id, order_number: params[0], params, payment_id: params[8] ?? null, payment_method: params[7], razorpay_payment_id: rzp, payment_status: params[9] }
    db.orders.push(row)
    txContext.getStore()?.orders.push(row)
    return [{ id, order_number: numbering.enabled ? params[0] : "MC-" + (10000 + id) }]
  }
  if (/INSERT INTO order_items/i.test(t)) {
    const itemRow = { params }
    db.orderItems.push(itemRow)
    txContext.getStore()?.items.push(itemRow)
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

// Transaction stand-in with advisory locks held until the transaction ends.
type MockClient = { id: number; statements: { text: string; params: unknown[] }[]; status: string }
export const transactionClients: MockClient[] = []
let clientSequence = 0
type TxContext = { client: MockClient; locks: LockRelease[]; held: Set<string>; orders: Row[]; items: Row[]; savepoint?: boolean; aborted?: boolean }
type LockRelease = () => void
const txContext = new AsyncLocalStorage<TxContext>()
const lockQueues = new Map<string, Promise<void>>()

async function acquirePaymentLock(key: string): Promise<void> {
  const ctx = txContext.getStore()
  if (!ctx) throw new Error("Advisory lock requested outside a transaction")
  if (ctx.held.has(key)) return
  ctx.held.add(key)
  const previous = lockQueues.get(key) ?? Promise.resolve()
  let release!: () => void
  const current = new Promise<void>((resolve) => { release = resolve })
  const tail = previous.then(() => current)
  lockQueues.set(key, tail)
  await previous
  ctx.locks.push(() => {
    release()
    if (lockQueues.get(key) === tail) lockQueues.delete(key)
  })
}

export async function withTransaction<T>(fn: (client: { query: (text: string, params?: unknown[]) => Promise<{ rows: Row[] }> }) => Promise<T>): Promise<T> {
  const client: MockClient = { id: ++clientSequence, statements: [], status: "active" }
  transactionClients.push(client)
  const ctx: TxContext = { client, locks: [] as (() => void)[], held: new Set<string>(), orders: [] as Row[], items: [] as Row[] }
  try {
    const result = await txContext.run(ctx, () => fn({
      query: async (text: string, params: unknown[] = []) => {
        const t = text.replace(/\s+/g, " ").trim()
        client.statements.push({ text: t, params })
        if (t === "SAVEPOINT order_number_insert") {
          ctx.savepoint = true
          return { rows: [] }
        }
        if (t === "ROLLBACK TO SAVEPOINT order_number_insert") {
          if (!ctx.savepoint) throw new Error("No savepoint to roll back to")
          ctx.aborted = false
          return { rows: [] }
        }
        if (t === "RELEASE SAVEPOINT order_number_insert") {
          ctx.savepoint = false
          return { rows: [] }
        }
        if (ctx.aborted) {
          const err: any = new Error("current transaction is aborted")
          err.code = "25P02"
          throw err
        }
        if (t.startsWith("SET LOCAL ")) return { rows: [] }
        try {
          const fault = numbering.fault
          if (fault && t.includes(fault.match)) {
            const err: any = new Error("mock transaction failure")
            err.code = fault.code
            if (fault.constraint) err.constraint = fault.constraint
            throw err
          }
          return { rows: await runText(text, params) }
        } catch (err) {
          if (numbering.enabled || numbering.fault) ctx.aborted = true
          throw err
        }
      },
    }))
    client.status = "committed"
    return result
  } catch (err) {
    db.orders = db.orders.filter((r) => !ctx.orders.includes(r))
    db.orderItems = db.orderItems.filter((r) => !ctx.items.includes(r))
    client.status = "rolled back"
    throw err
  } finally {
    for (const release of ctx.locks) release()
  }
}

export const numbering: {
  enabled: boolean
  barrier: number
  arrived: number
  waiters: LockRelease[]
  forceCollisions: number
  conflicts: number
  fault: null | { match: string; code: string; constraint?: string }
} = { enabled: false, barrier: 0, arrived: 0, waiters: [], forceCollisions: 0, conflicts: 0, fault: null }
