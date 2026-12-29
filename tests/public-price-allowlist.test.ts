import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { SignJWT } from "jose"
import {
  PUBLIC_PRODUCT_ALLOWLIST_KEYS,
  PUBLIC_VARIANT_ALLOWLIST_KEYS,
  toPublicProduct,
  toPublicVariant,
  serializeProductForActor,
} from "../lib/serializers/public-product.ts"
import {
  isPrivilegedActor,
  resolveRequestActor,
  resolveStrictJwtSecret,
  verifySessionToken,
} from "../lib/auth/privileged-session.ts"

const RETIRED_SECRET = ["your", "secret", "key", "change", "in", "production"].join("-")
const DUMMY_TEST_SECRET = "dummy-unit-test-secret-key-at-least-32-chars!"
const FORBIDDEN_INTERNAL_FIELDS = [
  "cost_price",
  "msp",
  "wholesale_price",
  "purchase_price",
  "buying_price",
  "supplier_id",
  "supplier_name",
  "margin",
  "profit",
]

async function mintTestJwt(payload: Record<string, unknown>, secret = DUMMY_TEST_SECRET): Promise<string> {
  return new SignJWT(payload)
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(secret))
}

function makeDirtyRawVariant(): Record<string, unknown> {
  return {
    id: 101,
    product_id: 42,
    name: "Standard",
    sku: "SKU-101",
    barcode: "8901234567890",
    color: "Black",
    size: "M",
    price: 999,
    mrp: 1299,
    image_url: "https://example.com/v.jpg",
    image_urls: ["https://example.com/v.jpg"],
    attributes: { material: "ABS" },
    status: "active",
    stock: 7,
    price_inr: 1299,
    discount_inr: 999,
    price_aed: 57.73,
    discount_aed: 44.4,
    available_inr: true,
    available_aed: true,
    stock_quantity: 7,
    // Internal / sensitive fields that must never leak to public callers
    cost_price: 410,
    msp: 850,
    wholesale_price: 420,
    purchase_price: 395,
    buying_price: 390,
    supplier_id: 12,
    supplier_name: "Internal Vendor Co",
    margin: 589,
    profit: 589,
  }
}

function makeDirtyRawProduct(): Record<string, unknown> {
  return {
    id: 42,
    name: "Test Headlight Assembly",
    description: "Public product description",
    price: 999,
    price_aed: 44.4,
    price_inr: 999,
    mrp: 1299,
    mrp_inr: 1299,
    mrp_aed: 57.73,
    primary_currency: "INR",
    image_url: "https://example.com/p.jpg",
    image_urls: ["https://example.com/p.jpg"],
    video_url: null,
    category_id: 5,
    category_name: "Lighting",
    is_available: true,
    is_featured: true,
    is_new: true,
    features: ["Waterproof"],
    specifications_text: "12V",
    warranty_months: 6,
    brand: "MotoTest",
    model: "MT-1",
    condition_type: "none",
    shop_category: "Both",
    stock_quantity: 7,
    sku: "8901234567890",
    variants: [makeDirtyRawVariant()],
    own_ecom_status: "active",
    created_at: "2026-12-01T00:00:00.000Z",
    updated_at: "2026-12-25T00:00:00.000Z",
    total_stock: 7,
    // Internal / sensitive fields
    cost_price: 410,
    msp: 850,
    wholesale_price: 420,
    purchase_price: 395,
    buying_price: 390,
    supplier_id: 12,
    supplier_name: "Internal Vendor Co",
    margin: 589,
    profit: 589,
  }
}

test("toPublicVariant output keys equal PUBLIC_VARIANT_ALLOWLIST_KEYS exactly", () => {
  const result = toPublicVariant(makeDirtyRawVariant())
  assert.deepEqual(
    Object.keys(result).sort(),
    [...PUBLIC_VARIANT_ALLOWLIST_KEYS].sort()
  )
  for (const forbidden of FORBIDDEN_INTERNAL_FIELDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(result, forbidden), false, `variant must not contain ${forbidden}`)
  }
  assert.equal(result.price, 999)
  assert.equal(result.mrp, 1299)
})

test("toPublicProduct output keys equal PUBLIC_PRODUCT_ALLOWLIST_KEYS exactly", () => {
  const result = toPublicProduct(makeDirtyRawProduct())
  assert.deepEqual(
    Object.keys(result).sort(),
    [...PUBLIC_PRODUCT_ALLOWLIST_KEYS].sort()
  )
  const serialized = JSON.stringify(result)
  for (const forbidden of FORBIDDEN_INTERNAL_FIELDS) {
    assert.equal(Object.prototype.hasOwnProperty.call(result, forbidden), false, `product must not contain ${forbidden}`)
    assert.equal(serialized.includes(`"${forbidden}"`), false, `JSON must not contain ${forbidden}`)
  }
  assert.equal(result.variants.length, 1)
  assert.deepEqual(
    Object.keys(result.variants[0]).sort(),
    [...PUBLIC_VARIANT_ALLOWLIST_KEYS].sort()
  )
})

test("anonymous request (including spoofed query params and headers) receives no cost or internal fields", async () => {
  const req = new Request("https://www.motocart.store/api/products?includeCost=true&role=admin", {
    headers: {
      "x-role": "admin",
      "x-include-cost": "true",
    },
  })
  const actor = await resolveRequestActor(req, DUMMY_TEST_SECRET)
  assert.equal(actor, null)
  assert.equal(isPrivilegedActor(actor), false)

  const out = serializeProductForActor(makeDirtyRawProduct(), actor)
  const json = JSON.stringify(out)
  for (const forbidden of FORBIDDEN_INTERNAL_FIELDS) {
    assert.equal(json.includes(`"${forbidden}"`), false, `anonymous response must not contain ${forbidden}`)
  }
})

test("non-privileged staff and customer sessions receive no cost or internal fields", async () => {
  for (const role of ["staff", "customer", "user", ""]) {
    const token = await mintTestJwt({ userId: 77, role })
    const req = new Request("https://www.motocart.store/api/products", {
      headers: { cookie: `auth-token=${token}` },
    })
    const actor = await resolveRequestActor(req, DUMMY_TEST_SECRET)
    assert.ok(actor, `expected verified actor for role=${role}`)
    assert.equal(isPrivilegedActor(actor), false, `role=${role} must not be privileged`)

    const out = serializeProductForActor(makeDirtyRawProduct(), actor)
    const json = JSON.stringify(out)
    for (const forbidden of FORBIDDEN_INTERNAL_FIELDS) {
      assert.equal(json.includes(`"${forbidden}"`), false, `role=${role} response must not contain ${forbidden}`)
    }
  }
})

test("verified admin and owner sessions retain access to cost_price and msp", async () => {
  for (const role of ["admin", "owner"]) {
    const token = await mintTestJwt({ userId: 1, role })
    const req = new Request("https://www.motocart.store/api/products", {
      headers: { cookie: `auth-token=${token}` },
    })
    const actor = await resolveRequestActor(req, DUMMY_TEST_SECRET)
    assert.ok(actor)
    assert.equal(isPrivilegedActor(actor), true, `role=${role} must be privileged`)

    const out = serializeProductForActor(makeDirtyRawProduct(), actor) as unknown as Record<string, unknown>
    assert.equal(out.msp, 850)
    const variants = out.variants as Record<string, unknown>[]
    assert.equal(variants[0].cost_price, 410)
    assert.equal(variants[0].msp, 850)
  }
})

test("JWT verification fails closed when configuration is missing or invalid", async () => {
  assert.equal(resolveStrictJwtSecret(undefined), null)
  assert.equal(resolveStrictJwtSecret("short"), null)
  assert.equal(resolveStrictJwtSecret(RETIRED_SECRET), null)

  const forged = await mintTestJwt({ userId: 1, role: "admin" }, RETIRED_SECRET)
  const actor = await verifySessionToken(forged, RETIRED_SECRET)
  assert.equal(actor, null)
})

test("product-service.ts uses explicit public SQL column lists (no p.* or pv.* and no cost_price in queries)", () => {
  const svcPath = path.resolve(process.cwd(), "lib/services/product-service.ts")
  const src = fs.readFileSync(svcPath, "utf8")
  // Strip line comments before checking SQL/code for wildcards or sensitive columns
  const codeOnly = src.replace(/\/\/.*$/gm, "")
  assert.equal(/\bp\.\*/.test(codeOnly), false, "product-service.ts must not contain p.*")
  assert.equal(/\bpv\.\*/.test(codeOnly), false, "product-service.ts must not contain pv.*")
  assert.equal(/\bcost_price\b/.test(codeOnly), false, "public product-service code must not reference cost_price")
  assert.equal(/\bwholesale_price\b/.test(codeOnly), false, "public product-service code must not reference wholesale_price")
  assert.equal(/\bmsp\b/.test(codeOnly), false, "public product-service code must not reference msp")
})
