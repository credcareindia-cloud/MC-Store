import test from "node:test"
import assert from "node:assert/strict"
import { createElement, Fragment } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { toPublicAttributes, toPublicFeatures, toPublicProduct } from "../lib/serializers/public-product.ts"

const groups: [string, string[]][] = [
  ["supplier", ["supplier", "Supplier Name", "SUPPLIER_ID"]],
  ["internal-notes", ["internal_notes", "Internal Notes", "INTERNAL-NOTE"]],
  ["unknown", ["custom_field", "Unknown", "miscellaneous"]],
]

for (const [group, names] of groups) {
  test("drops " + group + " names from pairs and key/value entries", () => {
    for (const name of names) {
      const entries = [
        [name, "hidden-data"],
        [name, ["hidden-data"]],
        [name, { value: "hidden-data" }],
        { key: name, value: "hidden-data" },
        { Name: name, Value: { text: "hidden-data" } },
        { label: name, value: ["hidden-data"] },
        { title: name, description: "hidden-data" },
        { [name]: "hidden-data" },
      ]
      const attrs = toPublicAttributes({ specifications: [["Color", "Black"], ...entries] })
      // An object whose only keys are unknown is returned empty.
      assert.deepEqual(attrs, { specifications: [["Color", "Black"], {}] }, name)
      assert.equal(JSON.stringify(attrs).includes("hidden-data"), false)
      assert.deepEqual(toPublicAttributes({ [name]: "hidden-data", material: "ABS" }), { material: "ABS" })

      const root = toPublicAttributes([["Material", "ABS"], ...entries])
      assert.deepEqual(root, [["Material", "ABS"], {}], name)
      assert.deepEqual(toPublicAttributes([name, "hidden-data"]), [], name)
      assert.deepEqual(toPublicAttributes({ key: name, value: "hidden-data" }), {}, name)

      const features = toPublicFeatures(["Waterproof", [name, "hidden-data"], { name, value: "hidden-data" }])
      assert.deepEqual(features, ["Waterproof"], name)
    }
  })
}

test("keeps customer-facing display names regardless of letter case", () => {
  const names = ["Color", "Colour", "MATERIAL", "Size", "Brand", "Model", "Warranty", "Storage", "Condition", "Fit"]
  const pairs = names.map((name) => [name, "shown"])
  assert.deepEqual(toPublicAttributes(pairs), pairs)
  const objects = names.map((name) => ({ name, value: "shown" }))
  assert.deepEqual(toPublicAttributes(objects), objects)
  assert.deepEqual(toPublicAttributes({ color: ["Red", "Blue"], compatibility: ["Swift", "Baleno"] }), {
    color: ["Red", "Blue"],
    compatibility: ["Swift", "Baleno"],
  })
})

test("drops pricing pairs with structured values at every position", () => {
  const pairs = [
    ["cost_price", ["hidden-data"]],
    ["msp", { value: "hidden-data" }],
    ["COST_PRICE", null],
    ["Msp", [["Color", "hidden-data"]]],
  ]
  for (const pair of pairs) {
    assert.deepEqual(toPublicAttributes(pair), [])
    assert.deepEqual(toPublicAttributes([pair, "plain", "another"]), ["plain", "another"])
    assert.deepEqual(toPublicAttributes({ specifications: pair, size: "L" }), { size: "L" })
    assert.deepEqual(toPublicAttributes({ color: [pair, "Red", "Blue"] }), { color: ["Red", "Blue"] })
    assert.deepEqual(toPublicFeatures([pair]), [])
  }
  assert.deepEqual(toPublicAttributes(["Dimensions", { length: "10", width: "20" }]), [
    "Dimensions",
    { length: "10", width: "20" },
  ])
  assert.deepEqual(toPublicAttributes(["Color", ["Red", "Blue"]]), ["Color", ["Red", "Blue"]])
})

function encode(value: unknown, times: number): string {
  let out = value
  for (let i = 0; i < times; i++) out = JSON.stringify(out)
  return out as string
}

test("sanitizes JSON encoded once or twice and drops malformed or more deeply encoded strings", () => {
  const data = { Color: "Black", supplier: "hidden-data" }
  for (const times of [1, 2]) {
    const encoded = encode(data, times)
    assert.deepEqual(toPublicAttributes({ specifications: encoded }), { specifications: { Color: "Black" } })
    assert.deepEqual(toPublicAttributes([encoded, "plain", "another"]), [{ Color: "Black" }, "plain", "another"])
    assert.deepEqual(toPublicFeatures([encoded]), ["Color: Black"])
    assert.deepEqual(toPublicAttributes([["Color", encoded], ["Size", "L"]]), [["Color", { Color: "Black" }], ["Size", "L"]])
  }
  for (const bad of ["{not json", "[broken", '"unterminated', encode(data, 3), encode(data, 4)]) {
    assert.deepEqual(toPublicAttributes({ color: bad, size: "L" }), { size: "L" }, bad)
    assert.deepEqual(toPublicAttributes([bad, "plain", "another"]), ["plain", "another"], bad)
    assert.deepEqual(toPublicAttributes([["Color", bad], ["Size", "L"]]), [["Size", "L"]], bad)
    assert.deepEqual(toPublicFeatures([bad, "Waterproof"]), ["Waterproof"], bad)
    assert.deepEqual(toPublicAttributes(bad), {})
    assert.deepEqual(toPublicFeatures(bad), [])
  }
  const encodedPair = JSON.stringify(["msp", { value: "hidden-data" }])
  assert.deepEqual(toPublicAttributes([encodedPair, JSON.stringify(["Material", "ABS"]), "plain"]), [
    ["Material", "ABS"],
    "plain",
  ])
})

test("product features are always strings that product cards can render", () => {
  const product = toPublicProduct({
    id: 42,
    name: "Synthetic product",
    features: [
      "Waterproof",
      { label: "Lightweight" },
      { Title: "Fit", Value: "Universal" },
      ["Material", "ABS"],
      { specifications: [["Color", "Black"], ["Size", "L"]] },
      [{ text: "Foldable" }, "Reusable", { name: "supplier", value: "hidden-data" }],
      null,
    ],
  })
  assert.equal(product.features.every((feature) => typeof feature === "string"), true)
  assert.deepEqual(product.features.slice(0, 5), [
    "Waterproof",
    "Lightweight",
    "Fit: Universal",
    "Material: ABS",
    "specifications: Color: Black, Size: L",
  ])
  assert.deepEqual(product.features.slice(5), ["Foldable", "Reusable"])
  const html = renderToStaticMarkup(
    createElement(Fragment, null, ...product.features.map((feature, idx) => createElement("span", { key: idx }, feature)))
  )
  assert.ok(html.includes("Lightweight"))
  assert.deepEqual(toPublicFeatures({ title: "Universal fit" }), ["Universal fit"])
  assert.deepEqual(toPublicFeatures(product.features), product.features)
})
