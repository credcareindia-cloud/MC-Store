import test from "node:test"
import assert from "node:assert/strict"
import {
  PUBLIC_PRODUCT_ALLOWLIST_KEYS,
  PUBLIC_PRODUCT_OPTIONAL_KEYS,
  PUBLIC_VARIANT_ALLOWLIST_KEYS,
} from "../lib/serializers/public-product.ts"
import { collectInternalKeyPaths } from "./helpers/fixtures.ts"

const DUMMY_SECRET = "dummy-route-test-secret-value-0123456789"
process.env.JWT_SECRET = DUMMY_SECRET

const productKeys = new Set<string>([...PUBLIC_PRODUCT_ALLOWLIST_KEYS, ...PUBLIC_PRODUCT_OPTIONAL_KEYS])
const variantKeys = new Set<string>(PUBLIC_VARIANT_ALLOWLIST_KEYS)

function assertNoInternalKeys(body: unknown, label: string) {
  const hits = collectInternalKeyPaths(body)
  assert.deepEqual(hits, [], label + " returned internal keys: " + hits.join(", "))
}

function assertProductShape(p: Record<string, unknown>, label: string) {
  for (const k of Object.keys(p)) {
    assert.ok(productKeys.has(k), label + " unexpected product key " + k)
  }
  const variants = Array.isArray(p.variants) ? p.variants : []
  for (const v of variants as Record<string, unknown>[]) {
    for (const k of Object.keys(v)) {
      assert.ok(variantKeys.has(k), label + " unexpected variant key " + k)
    }
  }
}

test("GET /api/products returns only public product fields at every depth", async () => {
  const { GET } = await import("../app/api/products/route.ts")
  const res = await GET(new Request("http://localhost/api/products"))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.ok(Array.isArray(body.items) && body.items.length === 1)
  for (const item of body.items) assertProductShape(item, "/api/products")
  assertNoInternalKeys(body, "/api/products")
})

test("GET /api/products/[id] returns only public product fields at every depth", async () => {
  const { GET } = await import("../app/api/products/[id]/route.ts")
  const res = await GET(new Request("http://localhost/api/products/42"), { params: Promise.resolve({ id: "42" }) })
  assert.equal(res.status, 200)
  const body = await res.json()
  assertProductShape(body.product, "/api/products/[id]")
  assertNoInternalKeys(body, "/api/products/[id]")
})

test("GET /api/products/recommended returns only public product fields at every depth", async () => {
  const { GET } = await import("../app/api/products/recommended/route.ts")
  const res = await GET(new Request("http://localhost/api/products/recommended?categoryId=5&excludeId=1") as never)
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.ok(Array.isArray(body.products) && body.products.length === 1)
  for (const item of body.products) assertProductShape(item, "/api/products/recommended")
  assertNoInternalKeys(body, "/api/products/recommended")
})

test("GET /api/products/search returns only public product fields at every depth", async () => {
  const { GET } = await import("../app/api/products/search/route.ts")
  const res = await GET(new Request("http://localhost/api/products/search?q=synthetic"))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.ok(Array.isArray(body.items) && body.items.length === 1)
  for (const item of body.items) assertProductShape(item, "/api/products/search")
  assertNoInternalKeys(body, "/api/products/search")
})

test("GET /api/store/trending-products returns only public variant fields at every depth", async () => {
  const { GET } = await import("../app/api/store/trending-products/route.ts")
  const res = await GET(new Request("http://localhost/api/store/trending-products"))
  assert.equal(res.status, 200)
  const body = await res.json()
  assert.ok(Array.isArray(body.products) && body.products.length === 1)
  const allowed = new Set([
    "id", "name", "slug", "price", "price_aed", "price_inr", "image", "image_url", "image_urls",
    "stock", "stock_quantity", "category", "category_name", "category_id", "brand", "is_available", "variants",
  ])
  for (const p of body.products) {
    for (const k of Object.keys(p)) assert.ok(allowed.has(k), "trending unexpected key " + k)
    for (const v of p.variants ?? []) {
      for (const k of Object.keys(v)) assert.ok(variantKeys.has(k), "trending unexpected variant key " + k)
    }
  }
  assertNoInternalKeys(body, "/api/store/trending-products")
})

