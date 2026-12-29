import { isPrivilegedActor, type VerifiedSessionActor } from "../auth/privileged-session.ts"

/**
 * Explicit allowlist of public variant fields.
 * Internal pricing/cost fields (cost_price, msp, wholesale_price, purchase_price,
 * margin, supplier_*, etc.) are intentionally excluded and must never be added here.
 */
export const PUBLIC_VARIANT_ALLOWLIST_KEYS = [
  "id",
  "product_id",
  "name",
  "sku",
  "barcode",
  "color",
  "size",
  "price",
  "mrp",
  "image_url",
  "image_urls",
  "attributes",
  "status",
  "stock",
  "price_inr",
  "discount_inr",
  "price_aed",
  "discount_aed",
  "available_inr",
  "available_aed",
  "stock_quantity",
] as const

/**
 * Explicit allowlist of public product fields.
 */
export const PUBLIC_PRODUCT_ALLOWLIST_KEYS = [
  "id",
  "name",
  "description",
  "price",
  "price_aed",
  "price_inr",
  "mrp",
  "mrp_inr",
  "mrp_aed",
  "primary_currency",
  "image_url",
  "image_urls",
  "video_url",
  "category_id",
  "category_name",
  "is_available",
  "is_featured",
  "is_new",
  "features",
  "specifications_text",
  "warranty_months",
  "brand",
  "model",
  "condition_type",
  "shop_category",
  "stock_quantity",
  "sku",
  "variants",
  "own_ecom_status",
  "created_at",
  "updated_at",
  "total_stock",
] as const

export const PUBLIC_PRODUCT_OPTIONAL_KEYS = [
  "avg_rating",
  "total_reviews",
] as const

export interface PublicVariant {
  id: number
  product_id: number
  name: string
  sku: string | null
  barcode: string | null
  color: string | null
  size: string | null
  price: number
  mrp: number
  image_url: string | null
  image_urls: string[]
  attributes: Record<string, unknown> | unknown[]
  status: string
  stock: number
  price_inr: number
  discount_inr: number
  price_aed: number
  discount_aed: number
  available_inr: boolean
  available_aed: boolean
  stock_quantity: number
}

export interface AdminVariant extends PublicVariant {
  cost_price: number | null
  msp: number | null
}

export interface PublicProduct {
  id: number
  name: string
  description: string
  price: number
  price_aed: number
  price_inr: number
  mrp: number
  mrp_inr: number
  mrp_aed: number
  primary_currency: string
  image_url: string | null
  image_urls: string[]
  video_url: string | null
  category_id: number | null
  category_name: string
  is_available: boolean
  is_featured: boolean
  is_new: boolean
  features: string[]
  specifications_text: string
  warranty_months: number
  brand: string
  model: string
  condition_type: string
  shop_category: string
  stock_quantity: number
  sku: string
  variants: PublicVariant[]
  own_ecom_status: string
  created_at: string
  updated_at: string
  total_stock: number
  avg_rating?: number
  total_reviews?: number
}

export interface AdminProduct extends Omit<PublicProduct, "variants"> {
  msp: number | null
  variants: AdminVariant[]
}

function toNum(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : parseFloat(String(v ?? fallback))
  return Number.isFinite(n) ? n : fallback
}

function toNullableNum(v: unknown): number | null {
  if (v === null || v === undefined || v === "") return null
  const n = typeof v === "number" ? v : parseFloat(String(v))
  return Number.isFinite(n) ? n : null
}

function toStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return []
  return v.filter((x): x is string => typeof x === "string" && x.length > 0)
}

function toPlainObject(v: unknown): Record<string, unknown> {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    return v as Record<string, unknown>
  }
  return {}
}


/**
 * Named public keys allowed inside variant `attributes` objects and inside
 * object entries of product `features`. Unknown nested keys are dropped.
 */
export const PUBLIC_NESTED_DETAIL_KEYS = [
  "material",
  "color",
  "colour",
  "size",
  "finish",
  "weight",
  "dimensions",
  "length",
  "width",
  "height",
  "capacity",
  "compatibility",
  "fit",
  "fitment",
  "storage",
  "storage_capacity",
  "condition",
  "model",
  "brand",
  "type",
  "style",
  "pattern",
  "label",
  "name",
  "title",
  "value",
  "description",
  "text",
  "icon",
  "unit",
  "warranty",
  "features",
  "specifications",
  "specification",
  "specs",
  "key",
] as const

// Matched case-insensitively, so "Color", "COLOR" and "color" are treated the same.
const PUBLIC_NESTED_DETAIL_KEY_SET = new Set<string>(PUBLIC_NESTED_DETAIL_KEYS.map((k) => k.toLowerCase()))

// Keys that can carry the attribute name in key/value style entries.
const DETAIL_NAME_KEYS = new Set(["key", "name", "label", "title"])

// Defense in depth: drop keys whose names match internal pricing terms at any depth.
const INTERNAL_NESTED_KEY_PATTERN = new RegExp(
  [["co", "st"].join(""), ["m", "sp"].join(""), ["pur", "chase"].join(""), ["mar", "gin"].join(""), ["whole", "sale"].join(""), ["land", "ing"].join("")].join("|"),
  "i"
)

const BLOCKED_OBJECT_KEYS = new Set(["__proto__", "prototype", "constructor"])

function isInternalDetailName(value: unknown): boolean {
  if (typeof value !== "string") return false
  const normalized = value.toLowerCase().replace(/[^a-z0-9]/g, "")
  return INTERNAL_NESTED_KEY_PATTERN.test(value) || /supplier|vendor|internal|private|notes?$/.test(normalized)
}

function normalizeDetailName(name: string): string {
  return name.trim().toLowerCase()
}

function isPublicDetailName(name: unknown): name is string {
  if (typeof name !== "string") return false
  return PUBLIC_NESTED_DETAIL_KEY_SET.has(normalizeDetailName(name)) && !isInternalDetailName(name)
}

/** Parse up to two JSON encodings. Malformed or more deeply encoded data is dropped. */
const INVALID_DETAIL = Symbol("invalid detail")

function parseJsonContainer(value: unknown): unknown {
  if (typeof value !== "string") return value
  let current: unknown = value
  let encodings = 0
  while (typeof current === "string") {
    const trimmed = current.trim()
    if (!(trimmed.startsWith("{") || trimmed.startsWith("[") || trimmed.startsWith('"'))) return current
    if (encodings >= 2) return INVALID_DETAIL
    try {
      current = JSON.parse(trimmed)
    } catch {
      return INVALID_DETAIL
    }
    encodings++
  }
  return current
}

/**
 * entry: an item that may be a named attribute (pair or key/value object).
 * root: the top-level attributes value.
 * container: a collection of named attributes, such as specifications.
 * values: the value of an accepted attribute, such as a list of colors.
 * feature: a product feature, which may be a descriptive label.
 */
type DetailMode = "entry" | "root" | "container" | "values" | "feature"

const DETAIL_CONTAINER_KEYS = new Set(["features", "specifications", "specification", "specs"])

function childMode(name: string, parent: DetailMode): DetailMode {
  if (DETAIL_CONTAINER_KEYS.has(normalizeDetailName(name))) {
    return parent === "feature" ? "feature" : "container"
  }
  return "values"
}

function isPair(value: unknown): value is [string, unknown] {
  return Array.isArray(value) && value.length === 2 && typeof value[0] === "string"
}

function sanitizePair(pair: [string, unknown], depth: number, parent: DetailMode): unknown {
  const [name, nested] = pair
  if (!isPublicDetailName(name)) return undefined
  const cleaned = sanitizePublicNestedValue(nested, depth + 1, childMode(name, parent))
  return cleaned === undefined ? undefined : [name, cleaned]
}

function sanitizePublicNestedValue(value: unknown, depth: number, mode: DetailMode = "entry"): unknown {
  if (depth > 6) return undefined
  value = parseJsonContainer(value)
  if (value === INVALID_DETAIL) return undefined
  if (value === null || typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
    return value
  }
  if (Array.isArray(value)) {
    if (isPair(value)) {
      if (mode !== "values") return sanitizePair(value, depth, mode)
      // Direct values of an accepted attribute, e.g. color: ["Red", "Blue"].
      if (isInternalDetailName(value[0])) return undefined
    }

    const out: unknown[] = []
    for (const item of value) {
      const parsed = parseJsonContainer(item)
      if (parsed === INVALID_DETAIL) continue
      let cleaned: unknown
      if (isPair(parsed)) {
        cleaned = sanitizePair(parsed, depth + 1, mode)
      } else {
        const next: DetailMode = mode === "feature" || mode === "values" ? mode : "entry"
        cleaned = sanitizePublicNestedValue(parsed, depth + 1, next)
      }
      if (cleaned !== undefined) out.push(cleaned)
    }
    return out
  }
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>
    const entries = Object.entries(source)
    const names = entries.filter(([key]) => DETAIL_NAME_KEYS.has(normalizeDetailName(key)))
    const hasKey = entries.some(([key]) => normalizeDetailName(key) === "key")
    const hasValue = entries.some(([key]) => normalizeDetailName(key) === "value")
    const isNamedEntry =
      names.length > 0 &&
      (hasKey || hasValue || mode === "entry" || mode === "container" || mode === "feature")
    const descriptiveFeature = mode === "feature" && !hasKey && !hasValue

    for (const [, nested] of names) {
      let name = nested
      if (typeof name === "string") {
        const parsedName = parseJsonContainer(name)
        if (parsedName === INVALID_DETAIL) return undefined
        name = parsedName
      }
      if (isInternalDetailName(name)) return undefined
      if (isNamedEntry && !descriptiveFeature && !isPublicDetailName(name)) return undefined
      if (descriptiveFeature && (name !== null && typeof name === "object")) return undefined
    }

    const out: Record<string, unknown> = {}
    for (const [key, nested] of entries) {
      if (BLOCKED_OBJECT_KEYS.has(key) || BLOCKED_OBJECT_KEYS.has(normalizeDetailName(key))) continue
      const normalized = normalizeDetailName(key)
      if (!PUBLIC_NESTED_DETAIL_KEY_SET.has(normalized)) continue
      if (isInternalDetailName(key)) continue

      let next: DetailMode = childMode(key, mode)
      if (isNamedEntry && (normalized === "value")) {
        // The named attribute determines how its value is read.
        const primary = names.find(([, n]) => typeof n === "string")
        next = primary ? childMode(primary[1] as string, mode) : "values"
      }
      const cleaned = sanitizePublicNestedValue(nested, depth + 1, next)
      if (cleaned !== undefined) out[key] = cleaned
    }
    // An entry whose identifying name was removed must not keep its value.
    const originalNames = names.length
    const remainingNames = Object.keys(out).filter((k) => DETAIL_NAME_KEYS.has(normalizeDetailName(k))).length
    if (isNamedEntry && originalNames > 0 && remainingNames === 0) return undefined
    return out
  }
  return undefined
}

/**
 * Allowlisted copy of variant attributes.
 * Accepts an object, an array (of objects or key/value pairs) or a JSON string
 * holding either shape, and keeps the original public shape.
 */
export function toPublicAttributes(raw: unknown): Record<string, unknown> | unknown[] {
  const parsed = parseJsonContainer(raw)
  if (Array.isArray(parsed)) {
    const cleaned = sanitizePublicNestedValue(parsed, 0, "root")
    return Array.isArray(cleaned) ? cleaned : []
  }
  const cleaned = sanitizePublicNestedValue(toPlainObject(parsed), 0, "root")
  return cleaned && typeof cleaned === "object" && !Array.isArray(cleaned)
    ? (cleaned as Record<string, unknown>)
    : {}
}

function featureScalar(value: unknown): string {
  if (typeof value === "string") return value
  if (typeof value === "number" || typeof value === "boolean") return String(value)
  if (isPair(value) && isPublicDetailName(value[0])) {
    const rest = featureScalar(value[1])
    return rest ? value[0] + ": " + rest : ""
  }
  if (Array.isArray(value)) return value.map(featureScalar).filter(Boolean).join(", ")
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
    const find = (keys: string[]) => {
      for (const key of keys) {
        const found = entries.find(([k]) => normalizeDetailName(k) === key)
        if (found) return found
      }
      return undefined
    }
    const label = find(["label", "title", "name", "key"])
    const val = find(["value"])
    const text = find(["text", "description"])
    const parts: string[] = []
    const used = new Set<string>()
    if (label) {
      used.add(label[0])
      const l = featureScalar(label[1])
      const v = val ? featureScalar(val[1]) : ""
      if (val) used.add(val[0])
      if (l && v) parts.push(l + ": " + v)
      else if (l || v) parts.push(l || v)
    } else if (val) {
      used.add(val[0])
      const v = featureScalar(val[1])
      if (v) parts.push(v)
    }
    if (text) {
      used.add(text[0])
      const t = featureScalar(text[1])
      if (t) parts.push(t)
    }
    for (const [k, v] of entries) {
      if (used.has(k) || normalizeDetailName(k) === "icon") continue
      const t = featureScalar(v)
      if (t) parts.push(normalizeDetailName(k) === "unit" ? t : k + ": " + t)
    }
    return parts.join(", ")
  }
  return ""
}

function sanitizeFeature(item: unknown, depth = 0): string[] {
  if (depth > 6) return []
  const parsed = parseJsonContainer(item)
  if (parsed === INVALID_DETAIL || parsed === null || parsed === undefined) return []
  if (typeof parsed === "string") return [parsed]
  if (typeof parsed !== "object") return []
  if (Array.isArray(parsed) && !isPair(parsed)) {
    return parsed.flatMap((nested) => {
      return sanitizeFeature(nested, depth + 1)
    })
  }
  const cleaned = sanitizePublicNestedValue(parsed, 0, "feature")
  if (cleaned === undefined) return []
  const text = featureScalar(cleaned)
  return text ? [text] : []
}

/** Allowlisted copy of product features, always returned as displayable strings. */
export function toPublicFeatures(raw: unknown): string[] {
  raw = parseJsonContainer(raw)
  if (raw === INVALID_DETAIL) return []
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    return sanitizeFeature(raw)
  }
  if (!Array.isArray(raw)) return []
  return raw.flatMap((item) => sanitizeFeature(item))
}

/**
 * Explicit allowlist serializer for a public product variant.
 * Picks only named public fields; never spreads or deletes from raw input.
 */
export function toPublicVariant(raw: Record<string, unknown>): PublicVariant {
  const price = toNum(raw.price)
  const rawMrp = toNum(raw.mrp)
  const mrp = rawMrp > 0 ? rawMrp : price
  const stock = toNum(raw.stock ?? raw.stock_quantity)
  const status = String(raw.status ?? "active")
  const priceInr = raw.price_inr !== undefined ? toNum(raw.price_inr) : (mrp > 0 ? mrp : price)
  const discountInr = raw.discount_inr !== undefined ? toNum(raw.discount_inr) : price
  const priceAed = raw.price_aed !== undefined ? toNum(raw.price_aed) : parseFloat((priceInr / 22.5).toFixed(2))
  const discountAed = raw.discount_aed !== undefined ? toNum(raw.discount_aed) : parseFloat((discountInr / 22.5).toFixed(2))

  return {
    id: toNum(raw.id),
    product_id: toNum(raw.product_id),
    name: String(raw.name ?? "Default"),
    sku: typeof raw.sku === "string" ? raw.sku : null,
    barcode: typeof raw.barcode === "string" ? raw.barcode : null,
    color: typeof raw.color === "string" ? raw.color : null,
    size: typeof raw.size === "string" ? raw.size : null,
    price,
    mrp,
    image_url: typeof raw.image_url === "string" && raw.image_url.trim() !== "" ? raw.image_url.trim() : null,
    image_urls: toStringArray(raw.image_urls),
    attributes: toPublicAttributes(raw.attributes),
    status,
    stock,
    price_inr: priceInr,
    discount_inr: discountInr,
    price_aed: priceAed,
    discount_aed: discountAed,
    available_inr: typeof raw.available_inr === "boolean" ? raw.available_inr : (status === "active" && (price > 0 || mrp > 0)),
    available_aed: typeof raw.available_aed === "boolean" ? raw.available_aed : (status === "active" && (price > 0 || mrp > 0)),
    stock_quantity: raw.stock_quantity !== undefined ? toNum(raw.stock_quantity) : stock,
  }
}

/**
 * Explicit allowlist serializer for a public storefront product.
 * Picks only named public fields and serializes every nested variant via toPublicVariant.
 */
export function toPublicProduct(raw: Record<string, unknown>): PublicProduct {
  const rawVariants = Array.isArray(raw.variants) ? raw.variants : []
  const variants = rawVariants.map((v) =>
    toPublicVariant((v && typeof v === "object" ? v : {}) as Record<string, unknown>)
  )

  const out: PublicProduct = {
    id: toNum(raw.id),
    name: String(raw.name ?? ""),
    description: typeof raw.description === "string" ? raw.description : "",
    price: toNum(raw.price),
    price_aed: toNum(raw.price_aed),
    price_inr: toNum(raw.price_inr),
    mrp: toNum(raw.mrp),
    mrp_inr: toNum(raw.mrp_inr),
    mrp_aed: toNum(raw.mrp_aed),
    primary_currency: typeof raw.primary_currency === "string" ? raw.primary_currency : "INR",
    image_url: typeof raw.image_url === "string" && raw.image_url.trim() !== "" ? raw.image_url.trim() : null,
    image_urls: toStringArray(raw.image_urls),
    video_url: typeof raw.video_url === "string" && raw.video_url.trim() !== "" ? raw.video_url.trim() : null,
    category_id: raw.category_id !== null && raw.category_id !== undefined ? toNum(raw.category_id) : null,
    category_name: typeof raw.category_name === "string" ? raw.category_name : "Common",
    is_available: Boolean(raw.is_available),
    is_featured: Boolean(raw.is_featured),
    is_new: Boolean(raw.is_new),
    features: toPublicFeatures(raw.features),
    specifications_text: typeof raw.specifications_text === "string" ? raw.specifications_text : "",
    warranty_months: toNum(raw.warranty_months),
    brand: typeof raw.brand === "string" ? raw.brand : "",
    model: typeof raw.model === "string" ? raw.model : "",
    condition_type: typeof raw.condition_type === "string" ? raw.condition_type : "none",
    shop_category: typeof raw.shop_category === "string" ? raw.shop_category : "Both",
    stock_quantity: toNum(raw.stock_quantity),
    sku: typeof raw.sku === "string" ? raw.sku : "",
    variants,
    own_ecom_status: String(raw.own_ecom_status ?? "active"),
    created_at: typeof raw.created_at === "string" ? raw.created_at : new Date().toISOString(),
    updated_at: typeof raw.updated_at === "string" ? raw.updated_at : new Date().toISOString(),
    total_stock: toNum(raw.total_stock),
  }

  if (raw.avg_rating !== undefined) {
    out.avg_rating = toNum(raw.avg_rating)
  }
  if (raw.total_reviews !== undefined) {
    out.total_reviews = toNum(raw.total_reviews)
  }

  return out
}


function asRecord(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {}
}

/**
 * Public snapshot for a stored wishlist item.
 * Keeps the public product allowlist plus the storefront display fields
 * `default_currency` and `selectedVariant` (itself reduced to public variant fields).
 */
export function toPublicWishlistItem(raw: unknown): Record<string, unknown> {
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw) } catch { raw = {} }
  }
  const src = asRecord(raw)
  const out: Record<string, unknown> = { ...toPublicProduct(src) }
  if (typeof src.default_currency === "string") out.default_currency = src.default_currency
  if (src.selectedVariant && typeof src.selectedVariant === "object" && !Array.isArray(src.selectedVariant)) {
    out.selectedVariant = toPublicVariant(src.selectedVariant as Record<string, unknown>)
  }
  return out
}

function toPublicCartLine(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null
  const src = raw as Record<string, unknown>
  const menu = asRecord(src.menuItem)
  const menuOut: Record<string, unknown> = { ...toPublicProduct(menu) }
  if (typeof menu.default_currency === "string") menuOut.default_currency = menu.default_currency
  const out: Record<string, unknown> = {
    menuItem: menuOut,
    quantity: toNum(src.quantity, 1),
  }
  if (typeof src.specialRequests === "string") out.specialRequests = src.specialRequests
  if (src.variant_id !== undefined && src.variant_id !== null) out.variant_id = toNum(src.variant_id)
  if (src.selected_variant && typeof src.selected_variant === "object" && !Array.isArray(src.selected_variant)) {
    out.selected_variant = toPublicVariant(src.selected_variant as Record<string, unknown>)
  }
  return out
}

/**
 * Public snapshot for stored cart data. Accepts the array shape saved by the
 * storefront, or an object wrapper with an `items` array.
 */
export function toPublicCartData(raw: unknown): unknown {
  if (typeof raw === "string") {
    try { raw = JSON.parse(raw) } catch { return [] }
  }
  if (Array.isArray(raw)) {
    return raw.map(toPublicCartLine).filter((line) => line !== null)
  }
  if (raw && typeof raw === "object" && Array.isArray((raw as Record<string, unknown>).items)) {
    const wrapper = raw as Record<string, unknown>
    return {
      items: (wrapper.items as unknown[]).map(toPublicCartLine).filter((line) => line !== null),
    }
  }
  return []
}

/**
 * Admin/owner variant serializer. Must only be called after verified server-side role check.
 */
export function toAdminVariant(raw: Record<string, unknown>): AdminVariant {
  const pub = toPublicVariant(raw)
  return {
    ...pub,
    cost_price: toNullableNum(raw.cost_price),
    msp: toNullableNum(raw.msp),
  }
}

/**
 * Admin/owner product serializer. Must only be called after verified server-side role check.
 */
export function toAdminProduct(raw: Record<string, unknown>): AdminProduct {
  const pub = toPublicProduct(raw)
  const rawVariants = Array.isArray(raw.variants) ? raw.variants : []
  const variants = rawVariants.map((v) =>
    toAdminVariant((v && typeof v === "object" ? v : {}) as Record<string, unknown>)
  )
  return {
    ...pub,
    msp: toNullableNum(raw.msp),
    variants,
  }
}

/**
 * Role-aware serializer: returns cost/internal pricing ONLY for a server-verified
 * admin or owner session. Anonymous callers and non-privileged staff/customers
 * always receive the strict public allowlist.
 */
export function serializeProductForActor(
  raw: Record<string, unknown>,
  actor: VerifiedSessionActor | null | undefined
): PublicProduct | AdminProduct {
  if (isPrivilegedActor(actor)) {
    return toAdminProduct(raw)
  }
  return toPublicProduct(raw)
}
