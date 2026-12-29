import test from "node:test"
import assert from "node:assert/strict"
import { toPublicProduct, toPublicVariant } from "../lib/serializers/public-product.ts"
import { collectInternalKeyPaths, internalFeatures, internalNested } from "./helpers/fixtures.ts"

test("public variant attributes keep only named nested detail keys", () => {
  const variant = toPublicVariant({
    id: 1,
    product_id: 42,
    name: "Standard",
    price: 999,
    attributes: internalNested(),
  })
  assert.deepEqual(variant.attributes, { material: "ABS", color: "Black" })
  assert.deepEqual(collectInternalKeyPaths(variant), [])
})

test("public product features and nested variant attributes keep only named detail keys", () => {
  const product = toPublicProduct({
    id: 42,
    name: "Synthetic product",
    price: 999,
    features: internalFeatures(),
    variants: [{ id: 1, product_id: 42, name: "Standard", price: 999, attributes: internalNested() }],
  })
  assert.deepEqual(product.features, ["Plain string feature", { label: "Waterproof" }])
  assert.deepEqual(product.variants[0].attributes, { material: "ABS", color: "Black" })
  assert.deepEqual(collectInternalKeyPaths(product), [])
})
