import { sql } from "@/lib/database"

/**
 * Server-side price calculation and validation for checkout.
 *
 * Every amount used to create an order or a payment order is computed here from
 * database values. Prices, discounts and totals sent by the browser are only
 * compared against the server result (see findPriceMismatch) and never used.
 *
 * Pricing sources (the same values the storefront displays):
 * - product_variants.price / product_variants.mrp for a chosen variant
 * - products.price when the product has no active variants
 * - INR selling price = variant price (falls back to mrp when price is 0)
 * - AED selling price = INR selling price / AED_RATE, rounded to 2 decimals
 */

export const AED_RATE = 22.5
export const PRICE_TOLERANCE = 0.01
export const PRICE_CHANGED_MESSAGE = "Prices have changed, please refresh"

export type Currency = "INR" | "AED"

export interface CheckoutLineInput {
  menuItemId?: unknown
  menu_item_id?: unknown
  id?: unknown
  variantId?: unknown
  variant_id?: unknown
  quantity?: unknown
  [key: string]: unknown
}

export interface GuestContact {
  email?: unknown
  phone?: unknown
}

export interface CheckoutInput {
  items?: unknown
  currency?: unknown
  orderType?: unknown
  deliveryState?: unknown
  couponCode?: unknown
  couponType?: unknown
  [key: string]: unknown
}

export interface PricedLine {
  index: number
  menuItemId: number | null
  variantId: number | null
  quantity: number
  unitPrice: number
  originalPrice: number
  lineTotal: number
  categoryId: string | null
  shopCategory: string | null
}

export interface AppliedCoupon {
  code: string
  kind: "offer" | "welcome"
  offerId: number | null
  welcomeCouponId?: number | null
  discountAmount: number
}

export interface CheckoutTotals {
  currency: Currency
  lines: PricedLine[]
  subtotal: number
  deliveryFee: number
  taxAmount: number
  discountAmount: number
  total: number
  coupon: AppliedCoupon | null
}

export class CheckoutPricingError extends Error {
  status: number
  constructor(message: string, status = 400) {
    super(message)
    this.name = "CheckoutPricingError"
    this.status = status
  }
}

export interface SessionUser {
  userId: number | string
  email?: string | null
}

type Row = Record<string, any>

export function roundMoney(value: number): number {
  return Math.round((value + Number.EPSILON) * 100) / 100
}

function toNum(v: unknown): number {
  if (v === null || v === undefined || v === "") return 0
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function toId(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null
  const n = Number(v)
  return Number.isInteger(n) && n > 0 ? n : null
}

export function normalizeCurrency(v: unknown): Currency {
  return v === "INR" ? "INR" : "AED"
}

/** Selling price for a variant row, mirroring lib/services/product-service mapVariant + the order page. */
export function variantSellingPrice(row: { price: unknown; mrp: unknown; status?: unknown }, currency: Currency) {
  const price = toNum(row.price)
  const rawMrp = toNum(row.mrp)
  const mrp = rawMrp > 0 ? rawMrp : price
  const status = String(row.status ?? "active")
  const available = status === "active" && (price > 0 || mrp > 0)

  const priceInr = mrp > 0 ? mrp : price
  const discountInr = price
  const priceAed = roundMoney((mrp > 0 ? mrp : price) / AED_RATE)
  const discountAed = roundMoney(price / AED_RATE)

  if (currency === "AED") {
    const unit = available && priceAed > 0 ? (discountAed > 0 ? discountAed : priceAed) : 0
    return { unitPrice: roundMoney(unit), originalPrice: priceAed, available }
  }
  const unit = available && priceInr > 0 ? (discountInr > 0 ? discountInr : priceInr) : 0
  return { unitPrice: roundMoney(unit), originalPrice: priceInr, available }
}

/** Selling price for a product without active variants (synthesised default variant). */
export function productSellingPrice(row: { price: unknown }, currency: Currency) {
  const price = toNum(row.price)
  if (currency === "AED") {
    const aed = roundMoney(price / AED_RATE)
    return { unitPrice: aed, originalPrice: aed, available: true }
  }
  return { unitPrice: roundMoney(price), originalPrice: roundMoney(price), available: true }
}

/** Delivery fee rules copied from the order page and the existing orders route. */
export function calculateDeliveryFee(orderType: unknown, currency: Currency, subtotal: number, deliveryState: unknown): number {
  // Checkout is delivery-only, so every order type uses the same delivery fee rules.
  if (currency === "AED") {
    if (subtotal >= 200) return 0
    if (subtotal >= 50) return 10
    return 20
  }
  if (subtotal >= 10000) return 0
  const isKerala = String(deliveryState ?? "").toLowerCase() === "kerala"
  return isKerala ? 70 : 140
}

async function loadVariant(variantId: number): Promise<Row | null> {
  const rows = await sql.query(
    `SELECT pv.id, pv.product_id, pv.price, pv.mrp, pv.status,
            p.category_id, p.shop_category
       FROM product_variants pv
       JOIN products p ON p.id = pv.product_id
      WHERE pv.id = $1
      LIMIT 1`,
    [variantId]
  )
  return rows[0] ?? null
}

async function loadProduct(productId: number): Promise<Row | null> {
  const rows = await sql.query(
    `SELECT p.id, p.price, p.category_id, p.shop_category
       FROM products p
      WHERE p.id = $1
      LIMIT 1`,
    [productId]
  )
  return rows[0] ?? null
}

async function loadFirstActiveVariant(productId: number): Promise<Row | null> {
  const rows = await sql.query(
    `SELECT pv.id, pv.product_id, pv.price, pv.mrp, pv.status
       FROM product_variants pv
      WHERE pv.product_id = $1
        AND (pv.status IS NULL OR pv.status = 'active')
      ORDER BY pv.id
      LIMIT 1`,
    [productId]
  )
  return rows[0] ?? null
}

async function priceLine(item: CheckoutLineInput, index: number, currency: Currency): Promise<PricedLine> {
  const quantityRaw = Number(item.quantity)
  if (!Number.isInteger(quantityRaw) || quantityRaw < 1 || quantityRaw > 1000) {
    throw new CheckoutPricingError("Invalid item quantity", 400)
  }
  const quantity = quantityRaw

  const variantId = toId(item.variantId ?? item.variant_id)
  const menuItemId = toId(item.menuItemId ?? item.menu_item_id ?? item.id)

  let priced: { unitPrice: number; originalPrice: number; available: boolean }
  let categoryId: string | null = null
  let shopCategory: string | null = null
  let resolvedVariantId: number | null = variantId
  let resolvedProductId: number | null = menuItemId

  if (variantId) {
    const variant = await loadVariant(variantId)
    if (!variant) throw new CheckoutPricingError("One or more items are no longer available", 400)
    if (menuItemId && Number(variant.product_id) !== menuItemId) {
      throw new CheckoutPricingError("One or more items are no longer available", 400)
    }
    resolvedProductId = Number(variant.product_id)
    priced = variantSellingPrice(variant as any, currency)
    categoryId = variant.category_id !== null && variant.category_id !== undefined ? String(variant.category_id) : null
    shopCategory = typeof variant.shop_category === "string" ? variant.shop_category : null
  } else if (menuItemId) {
    const product = await loadProduct(menuItemId)
    if (!product) throw new CheckoutPricingError("One or more items are no longer available", 400)
    categoryId = product.category_id !== null && product.category_id !== undefined ? String(product.category_id) : null
    shopCategory = typeof product.shop_category === "string" ? product.shop_category : null
    const variant = await loadFirstActiveVariant(menuItemId)
    if (variant) {
      resolvedVariantId = Number(variant.id)
      priced = variantSellingPrice(variant as any, currency)
    } else {
      priced = productSellingPrice(product as any, currency)
    }
  } else {
    throw new CheckoutPricingError("Each item must reference a product", 400)
  }

  if (!priced.available || !(priced.unitPrice > 0)) {
    throw new CheckoutPricingError("One or more items are not available in the selected currency", 400)
  }

  return {
    index,
    menuItemId: resolvedProductId,
    variantId: resolvedVariantId,
    quantity,
    unitPrice: priced.unitPrice,
    originalPrice: roundMoney(priced.originalPrice),
    lineTotal: roundMoney(priced.unitPrice * quantity),
    categoryId,
    shopCategory,
  }
}

export function normalizeGuestEmail(v: unknown): string | null {
  if (typeof v !== "string") return null
  const e = v.trim().toLowerCase()
  return e.includes("@") ? e : null
}

export function normalizeGuestPhone(v: unknown): string | null {
  if (typeof v !== "string" && typeof v !== "number") return null
  const digits = String(v).replace(/\D/g, "")
  return digits.length >= 6 ? "guest-phone:" + digits : null
}

function parseJsonArray(v: unknown): string[] | null {
  if (v === null || v === undefined || v === "") return null
  try {
    const parsed = typeof v === "string" ? JSON.parse(v) : v
    return Array.isArray(parsed) ? parsed.map((x) => String(x)) : null
  } catch {
    return null
  }
}

async function countUserOrders(user: SessionUser): Promise<number> {
  const internal = await resolveInternalUserId(user)
  const rows = await sql`
    SELECT COUNT(*)::int AS order_count
    FROM orders
    WHERE (user_id IS NOT NULL AND user_id::text = ${internal !== null ? String(internal) : String(user.userId)})
       OR (clerk_user_id IS NOT NULL AND clerk_user_id = ${String(user.userId)})
  `
  return Number(rows[0]?.order_count ?? 0)
}

/** Primary key of the users row named by a verified session, or null when it is not a valid id. */
export function sessionUserPrimaryKey(user: SessionUser): number | null {
  const raw = String(user.userId ?? "")
  if (!/^[1-9][0-9]*$/.test(raw)) return null
  const id = Number(raw)
  return Number.isSafeInteger(id) && id <= 2147483647 ? id : null
}

async function resolveInternalUserId(user: SessionUser): Promise<number | null> {
  const id = sessionUserPrimaryKey(user)
  if (id === null) return null
  const rows = await sql`
    SELECT id FROM users WHERE id = ${id} LIMIT 1
  `
  return rows.length > 0 ? Number(rows[0].id) : null
}

export type CouponQuery = (text: string, params?: unknown[]) => Promise<any[]>

/** Canonical identity used for every offer usage read and write, stored in offer_usage.user_id. */
export interface CouponIdentity {
  key: string | null
  email: string | null
  internalUserId: number | null
}

// Older guest rows may have no user_id; their email is the guest identity.
export const COUPON_IDENTITY_SQL = "COALESCE(offer_usage.user_id, LOWER(BTRIM(offer_usage.user_email)))"

export async function resolveCouponIdentity(
  q: CouponQuery,
  user: SessionUser | null,
  guest?: GuestContact | null
): Promise<CouponIdentity> {
  if (user) {
    const pk = sessionUserPrimaryKey(user)
    if (pk === null) return { key: null, email: null, internalUserId: null }
    const rows = await q("SELECT id, email FROM users WHERE id = $1 LIMIT 1", [pk])
    if (rows.length === 0) return { key: null, email: null, internalUserId: null }
    const id = Number(rows[0].id)
    return { key: String(id), email: normalizeGuestEmail(rows[0].email), internalUserId: id }
  }
  const email = normalizeGuestEmail(guest?.email)
  if (email) return { key: email, email, internalUserId: null }
  return { key: normalizeGuestPhone(guest?.phone), email: null, internalUserId: null }
}

// Count usage across a guest email and the account(s) with that normalized email.
// Each usage row is counted once. Writes continue to use the caller's own identity.
export const COUPON_SHARED_USAGE_SQL =
  "($2::text IS NOT NULL AND (" + COUPON_IDENTITY_SQL + " = $2 OR ($3::text IS NOT NULL AND (" +
  COUPON_IDENTITY_SQL + " = $3 OR EXISTS (SELECT 1 FROM users linked_user WHERE linked_user.id::text = offer_usage.user_id::text" +
  " AND LOWER(BTRIM(linked_user.email)) = $3)))))"

export async function countCouponUsage(q: CouponQuery, offerId: unknown, identity: CouponIdentity): Promise<number> {
  if (identity.key === null) return 0
  const rows = await q(
    "SELECT COALESCE(SUM(usage_count), 0) AS usage_count FROM offer_usage WHERE offer_id = $1 AND " +
      COUPON_SHARED_USAGE_SQL,
    [offerId, identity.key, identity.email]
  )
  return parseInt(String(rows[0]?.usage_count ?? "0"))
}

async function evaluateOfferCoupon(
  code: string,
  subtotal: number,
  currency: Currency,
  lines: PricedLine[],
  user: SessionUser | null,
  guest?: GuestContact | null
): Promise<AppliedCoupon | null> {
  const offers = await sql`
    SELECT * FROM offers
    WHERE is_active = TRUE
      AND start_date <= NOW()
      AND end_date >= NOW()
    ORDER BY COALESCE(priority, 0) DESC, created_at DESC
  `
  let matchedOffer: Row | null = null
  let matchedDiscount: Row | null = null
  for (const offer of offers as Row[]) {
    try {
      const discounts = typeof offer.offers === "string" ? JSON.parse(offer.offers) : offer.offers
      if (!Array.isArray(discounts)) continue
      for (const discount of discounts) {
        const prefix = discount.type === "cash" ? "CASH" : "SPIN"
        const regex = new RegExp(`^${prefix}${discount.value}[A-Z0-9]+$`, "i")
        if (regex.test(code)) {
          matchedOffer = offer
          matchedDiscount = discount
          break
        }
      }
    } catch {
      continue
    }
    if (matchedOffer) break
  }
  if (!matchedOffer || !matchedDiscount) return null

  const minOrder = currency === "AED" ? toNum(matchedOffer.minimum_order_value_aed) : toNum(matchedOffer.minimum_order_value_inr)
  const maxOrderRaw = currency === "AED" ? matchedOffer.maximum_order_value_aed : matchedOffer.maximum_order_value_inr
  const maxOrder = maxOrderRaw ? toNum(maxOrderRaw) : null
  const perUser = matchedOffer.usage_limit_per_user ? parseInt(matchedOffer.usage_limit_per_user) : null
  const totalLimit = matchedOffer.total_usage_limit ? parseInt(matchedOffer.total_usage_limit) : null
  const shopRestriction = matchedOffer.shop_restriction ?? null
  const userType = matchedOffer.user_type_restriction ?? null
  const allowed = parseJsonArray(matchedOffer.allowed_categories)
  const excluded = parseJsonArray(matchedOffer.excluded_categories)

  if (minOrder > 0 && subtotal < minOrder) {
    throw new CheckoutPricingError("Coupon is not valid for this order", 400)
  }
  if (maxOrder && subtotal > maxOrder) {
    throw new CheckoutPricingError("Coupon is not valid for this order", 400)
  }

  if (userType && String(userType).trim() !== "") {
    if (user) {
      const count = await countUserOrders(user)
      if (userType === "new" && count > 0) throw new CheckoutPricingError("Coupon is not valid for this account", 400)
      if (userType === "returning" && count === 0) throw new CheckoutPricingError("Coupon is not valid for this account", 400)
    } else if (userType === "returning") {
      throw new CheckoutPricingError("Coupon requires login", 400)
    }
  }

  // The checkout page always validates offers with shopId 'A'.
  const shopId = "A"
  if (shopRestriction && shopId !== shopRestriction) {
    throw new CheckoutPricingError("Coupon is not valid for this shop", 400)
  }

  // Usage limits apply to signed-in customers and guests alike.
  if (perUser) {
    const q: CouponQuery = (text, params = []) => sql.query(text, params)
    const identity = await resolveCouponIdentity(q, user, guest)
    if (user && identity.internalUserId === null) {
      throw new CheckoutPricingError("Coupon is not valid for this account", 400)
    }
    const used = await countCouponUsage(q, matchedOffer.id, identity)
    if (used >= perUser) throw new CheckoutPricingError("Coupon usage limit reached", 400)
  }
  if (totalLimit) {
    const total = await sql`
      SELECT COALESCE(SUM(usage_count), 0) AS total_usage
      FROM offer_usage
      WHERE offer_id = ${matchedOffer.id}
    `
    if (parseInt(total[0]?.total_usage ?? "0") >= totalLimit) {
      throw new CheckoutPricingError("Coupon usage limit reached", 400)
    }
  }

  if (allowed || excluded || shopRestriction) {
    for (const line of lines) {
      if (allowed && line.categoryId !== null && !allowed.includes(line.categoryId)) {
        throw new CheckoutPricingError("Coupon is not valid for some items in the cart", 400)
      }
      if (excluded && line.categoryId !== null && excluded.includes(line.categoryId)) {
        throw new CheckoutPricingError("Coupon is not valid for some items in the cart", 400)
      }
      if (shopRestriction && line.shopCategory && line.shopCategory !== "Both" && line.shopCategory !== shopRestriction) {
        throw new CheckoutPricingError("Coupon is not valid for some items in the cart", 400)
      }
    }
  }

  let discount = 0
  if (matchedDiscount.type === "percentage") {
    discount = (subtotal * toNum(matchedDiscount.value)) / 100
  } else if (matchedDiscount.type === "cash") {
    discount = Math.min(toNum(matchedDiscount.value), subtotal)
  }
  if (maxOrder && discount > maxOrder) discount = maxOrder

  return { code, kind: "offer", offerId: Number(matchedOffer.id), discountAmount: roundMoney(discount) }
}

async function evaluateWelcomeCoupon(
  code: string,
  subtotal: number,
  currency: Currency,
  user: SessionUser | null
): Promise<AppliedCoupon | null> {
  const rows = await sql`
    SELECT id, code, discount_type, discount_value_inr, discount_value_aed,
           minimum_purchase_inr, minimum_purchase_aed, max_purchase_inr, max_purchase_aed,
           user_type_restriction, is_active, valid_from, valid_to
    FROM welcome_coupons
    WHERE UPPER(code) = UPPER(${code})
      AND is_active = TRUE
    LIMIT 1
  `
  if (rows.length === 0) return null
  const coupon = rows[0] as Row

  if (!user) throw new CheckoutPricingError("Coupon requires login", 401)

  const now = new Date()
  if (coupon.valid_from && now < new Date(coupon.valid_from)) throw new CheckoutPricingError("Coupon is not yet valid", 400)
  if (coupon.valid_to && now > new Date(coupon.valid_to)) throw new CheckoutPricingError("Coupon has expired", 400)

  const internalUserId = await resolveInternalUserId(user)
  if (internalUserId === null) throw new CheckoutPricingError("Coupon is not valid for this account", 400)

  const restriction = String(coupon.user_type_restriction ?? "").toLowerCase()
  if (restriction && restriction !== "all") {
    const count = await countUserOrders(user)
    if (restriction === "new" && count > 0) throw new CheckoutPricingError("Coupon is not valid for this account", 400)
    if (restriction === "returning" && count === 0) throw new CheckoutPricingError("Coupon is not valid for this account", 400)
  }

  const used = await sql`
    SELECT id, is_redeemed
    FROM welcome_coupons_used
    WHERE user_id = ${internalUserId}
      AND welcome_coupon_id = ${coupon.id}
    LIMIT 1
  `
  if (used.length > 0 && used[0].is_redeemed === true) {
    throw new CheckoutPricingError("Coupon has already been used", 400)
  }

  const isAed = currency === "AED"
  const discountValue = isAed ? toNum(coupon.discount_value_aed) : toNum(coupon.discount_value_inr)
  const minPurchase = isAed ? toNum(coupon.minimum_purchase_aed) : toNum(coupon.minimum_purchase_inr)
  const maxCap = isAed ? toNum(coupon.max_purchase_aed) : toNum(coupon.max_purchase_inr)

  if (subtotal < minPurchase) throw new CheckoutPricingError("Coupon is not valid for this order", 400)

  let discount = 0
  if (coupon.discount_type === "flat") {
    discount = Math.min(discountValue, subtotal)
  } else if (coupon.discount_type === "percent") {
    discount = (subtotal * discountValue) / 100
    if (maxCap > 0) discount = Math.min(discount, maxCap)
  } else {
    throw new CheckoutPricingError("Coupon is not valid", 400)
  }

  return { code: String(coupon.code), kind: "welcome", offerId: null, welcomeCouponId: Number(coupon.id), discountAmount: roundMoney(discount) }
}

/**
 * Resolve a coupon code using the same rules as /api/offers/validate and
 * /api/offers/welcome-coupons-validate. The checkout page tries the offer
 * endpoint first (or the welcome endpoint first when the code is one of the
 * user's welcome coupons); both are tried here, preferring the declared type.
 */
export async function resolveCoupon(
  rawCode: unknown,
  couponType: unknown,
  subtotal: number,
  currency: Currency,
  lines: PricedLine[],
  user: SessionUser | null,
  guest?: GuestContact | null
): Promise<AppliedCoupon | null> {
  if (rawCode === null || rawCode === undefined || String(rawCode).trim() === "") return null
  const code = String(rawCode).toUpperCase().trim()

  const tryOffer = () => evaluateOfferCoupon(code, subtotal, currency, lines, user, guest)
  const tryWelcome = () => evaluateWelcomeCoupon(code, subtotal, currency, user)

  const order = couponType === "welcome" ? [tryWelcome, tryOffer] : [tryOffer, tryWelcome]
  for (const attempt of order) {
    const result = await attempt()
    if (result) return result
  }
  throw new CheckoutPricingError("Coupon is not valid", 400)
}

/** Compute every checkout amount from database values. */
export async function calculateCheckoutTotals(input: CheckoutInput, user: SessionUser | null): Promise<CheckoutTotals> {
  const items = Array.isArray(input.items) ? (input.items as CheckoutLineInput[]) : []
  if (items.length === 0) throw new CheckoutPricingError("Order must contain at least one item", 400)
  if (items.length > 200) throw new CheckoutPricingError("Too many items", 400)

  if (input.currency !== undefined && input.currency !== null && input.currency !== "INR" && input.currency !== "AED") {
    throw new CheckoutPricingError("Unsupported currency", 400)
  }
  const currency = normalizeCurrency(input.currency)
  const lines: PricedLine[] = []
  for (let i = 0; i < items.length; i++) {
    lines.push(await priceLine(items[i] ?? {}, i, currency))
  }

  const subtotal = roundMoney(lines.reduce((sum, line) => sum + line.unitPrice * line.quantity, 0))
  const deliveryFee = calculateDeliveryFee(input.orderType, currency, subtotal, input.deliveryState)
  const taxAmount = 0
  const coupon = await resolveCoupon(input.couponCode, input.couponType, subtotal, currency, lines, user, {
    email: input.customerEmail,
    phone: input.customerPhone,
  })
  const discountAmount = coupon ? Math.min(coupon.discountAmount, subtotal) : 0
  const total = roundMoney(Math.max(0, subtotal + deliveryFee + taxAmount - discountAmount))

  return { currency, lines, subtotal, deliveryFee, taxAmount, discountAmount: roundMoney(discountAmount), total, coupon }
}

function differs(clientValue: unknown, serverValue: number): boolean {
  if (clientValue === null || clientValue === undefined || clientValue === "") return false
  const n = Number(clientValue)
  if (!Number.isFinite(n)) return true
  return Math.abs(roundMoney(n) - roundMoney(serverValue)) > PRICE_TOLERANCE + 1e-9
}

/**
 * Compare amounts sent by the browser with the server result.
 * Returns a short field name when a sent amount differs beyond the tolerance.
 */
export function findPriceMismatch(input: CheckoutInput, totals: CheckoutTotals): string | null {
  const items = Array.isArray(input.items) ? (input.items as CheckoutLineInput[]) : []
  for (const line of totals.lines) {
    const sent = items[line.index] ?? {}
    if (differs(sent.unitPrice ?? sent.unit_price, line.unitPrice)) return "unitPrice"
  }
  if (differs(input.totalAmount, totals.total)) return "totalAmount"
  if (differs(input.discountAmount, totals.discountAmount)) return "discountAmount"
  if (differs(input.deliveryFee, totals.deliveryFee)) return "deliveryFee"
  return null
}

/** Convert a major-unit amount to the minor unit Razorpay expects. */
export function toMinorUnits(amount: number): number {
  return Math.round(roundMoney(amount) * 100)
}
