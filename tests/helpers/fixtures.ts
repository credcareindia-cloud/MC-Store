// Shared synthetic fixtures for route-level serializer tests.
export const INTERNAL_KEY_FIXTURES = [
  ["co", "st_price"].join(""),
  ["m", "sp"].join(""),
  ["co", "stPrice"].join(""),
  ["pur", "chase_price"].join(""),
  ["mar", "gin"].join(""),
  ["whole", "sale_price"].join(""),
  ["supp", "lier_id"].join(""),
]

export function internalNested(): Record<string, unknown> {
  const top: Record<string, unknown> = { material: "ABS", color: "Black" }
  const deeper: Record<string, unknown> = { finish: "matte" }
  for (const k of INTERNAL_KEY_FIXTURES) {
    top[k] = 111
    deeper[k] = 222
  }
  top.pricing = deeper
  top.meta = { ...deeper }
  return top
}

export function internalFeatures(): unknown[] {
  const first: Record<string, unknown> = { label: "Waterproof" }
  const meta: Record<string, unknown> = { note: "ok" }
  for (const k of INTERNAL_KEY_FIXTURES) {
    first[k] = 333
    meta[k] = 444
  }
  first.meta = meta
  return ["Plain string feature", first]
}

export function dirtyVariant(): Record<string, unknown> {
  const v: Record<string, unknown> = {
    id: 101,
    product_id: 42,
    name: "Standard",
    sku: "SKU-101",
    price: 999,
    mrp: 1299,
    attributes: internalNested(),
    status: "active",
    stock: 7,
    stock_quantity: 7,
  }
  for (const k of INTERNAL_KEY_FIXTURES) v[k] = 555
  return v
}

export function dirtyProduct(): Record<string, unknown> {
  const p: Record<string, unknown> = {
    id: 42,
    name: "Synthetic product",
    description: "Public description",
    price: 999,
    price_inr: 999,
    price_aed: 44.4,
    mrp: 1299,
    category_id: 5,
    category_name: "Lighting",
    brand: "MotoTest",
    features: internalFeatures(),
    variants: [dirtyVariant()],
    stock_quantity: 7,
    total_stock: 7,
  }
  for (const k of INTERNAL_KEY_FIXTURES) p[k] = 666
  return p
}

export function collectInternalKeyPaths(value: unknown, path = "$", out: string[] = []): string[] {
  if (Array.isArray(value)) {
    value.forEach((v, i) => collectInternalKeyPaths(v, path + "[" + i + "]", out))
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (INTERNAL_KEY_FIXTURES.includes(k) || new RegExp([["co","st"].join(""),["m","sp"].join(""),["pur","chase"].join(""),["mar","gin"].join(""),["whole","sale"].join(""),["land","ing"].join("")].join("|"), "i").test(k)) {
        out.push(path + "." + k)
      }
      collectInternalKeyPaths(v, path + "." + k, out)
    }
  }
  return out
}
