import test from "node:test"
import assert from "node:assert/strict"
import { toPublicAttributes, toPublicFeatures, toPublicProduct, toPublicVariant } from "../lib/serializers/public-product.ts"

const internalKeys = ["cost_price", "msp", "costPrice", "purchase_price", "margin"]

function collectKeys(value: unknown, found: string[] = []): string[] {
  if (Array.isArray(value)) {
    if (value.length === 2 && typeof value[0] === "string") found.push(value[0])
    for (const item of value) collectKeys(item, found)
  } else if (value && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      found.push(k)
      if (["key", "name", "label", "title"].includes(k.toLowerCase()) && typeof v === "string") found.push(v)
      collectKeys(v, found)
    }
  }
  return found
}

function assertNoInternal(value: unknown) {
  const keys = collectKeys(value).map((k) => k.toLowerCase().replace(/[^a-z]/g, ""))
  for (const bad of ["costprice", "msp", "costprice", "purchaseprice", "margin"]) {
    assert.equal(keys.includes(bad), false, "internal key present: " + bad + " in " + JSON.stringify(value))
  }
}

test("nested detail allowlist matches keys regardless of letter case", () => {
  const attrs = toPublicAttributes({
    Color: "Black",
    MATERIAL: "ABS",
    Size: "L",
    Cost_Price: 100,
    MSP: 200,
    costPrice: 100,
    Purchase_Price: 90,
    Margin: 10,
    Unknown_Field: "x",
  })
  assert.deepEqual(attrs, { Color: "Black", MATERIAL: "ABS", Size: "L" })
  assertNoInternal(attrs)
})

test("nested detail values drop internal keys in different letter cases at deeper levels", () => {
  const attrs = toPublicAttributes({
    specifications: { Weight: "2kg", COST_PRICE: 5, specs: { Msp: 1, color: "Red" } },
  })
  assertNoInternal(attrs)
  assert.deepEqual(attrs, { specifications: { Weight: "2kg", specs: { color: "Red" } } })
})

test("array attributes of objects keep public entries and drop internal keys", () => {
  const raw = [
    { name: "Material", value: "ABS", cost_price: 10 },
    { label: "Finish", value: "Matte", MSP: 20 },
    { key: "Cost_Price", value: 99 },
    { name: "msp", value: 50 },
    "Plain entry",
  ]
  const attrs = toPublicAttributes(raw)
  assert.ok(Array.isArray(attrs))
  assert.deepEqual(attrs, [
    { name: "Material", value: "ABS" },
    { label: "Finish", value: "Matte" },
    "Plain entry",
  ])
  assertNoInternal(attrs)
})

test("array attributes of key/value pairs keep public pairs and drop internal pairs", () => {
  const raw = [
    ["Material", "ABS"],
    ["Color", "Black"],
    ["cost_price", 120],
    ["CostPrice", 120],
    ["MSP", 150],
    ["purchase_price", 80],
    ["Margin", 5],
  ]
  const attrs = toPublicAttributes(raw)
  assert.deepEqual(attrs, [
    ["Material", "ABS"],
    ["Color", "Black"],
  ])
  assertNoInternal(attrs)
})

test("attributes stored as a JSON string are parsed and sanitized", () => {
  const objectString = JSON.stringify({ color: "Blue", Cost_Price: 10, specs: { msp: 3, size: "M" } })
  assert.deepEqual(toPublicAttributes(objectString), { color: "Blue", specs: { size: "M" } })

  const arrayString = JSON.stringify([{ name: "Material", value: "ABS", costPrice: 2 }, ["margin", 4]])
  assert.deepEqual(toPublicAttributes(arrayString), [{ name: "Material", value: "ABS" }])

  assert.deepEqual(toPublicAttributes("{not json"), {})
  assert.deepEqual(toPublicAttributes("plain text"), {})
})

test("features stored as a JSON string or containing key/value pairs are sanitized", () => {
  const featuresString = JSON.stringify(["Waterproof", { label: "Lightweight", cost_price: 1 }, { name: "MSP", value: 4 }])
  const features = toPublicFeatures(featuresString)
  assert.deepEqual(features, ["Waterproof", { label: "Lightweight" }])
  assertNoInternal(features)

  const pairs = toPublicFeatures([["Material", "ABS"], ["cost_price", 9]])
  assert.deepEqual(pairs, [["Material", "ABS"]])
})

test("variant and product serializers apply the updated nested handling", () => {
  const variant = toPublicVariant({
    id: 1,
    product_id: 42,
    name: "Standard",
    price: 999,
    attributes: JSON.stringify([["Color", "Black"], ["COST_PRICE", 1]]),
  })
  assert.deepEqual(variant.attributes, [["Color", "Black"]])

  const product = toPublicProduct({
    id: 42,
    name: "Synthetic product",
    price: 999,
    features: [{ Title: "Fit", Value: "Universal", Margin: 2 }],
    variants: [{ id: 1, product_id: 42, attributes: [{ Key: "Size", value: "L", purchase_price: 3 }] }],
  })
  assert.deepEqual(product.features, [{ Title: "Fit", Value: "Universal" }])
  assert.deepEqual(product.variants[0].attributes, [{ Key: "Size", value: "L" }])
  for (const k of internalKeys) {
    assert.equal(JSON.stringify(product).toLowerCase().includes(k.toLowerCase()), false)
  }
})
