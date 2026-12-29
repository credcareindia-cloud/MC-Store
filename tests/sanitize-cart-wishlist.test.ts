import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { sanitizeStored, readBackup } from "../scripts/oneoff/sanitize-cart-wishlist.ts"
import { dirtyProduct, dirtyVariant, collectInternalKeyPaths } from "./helpers/fixtures.ts"

test("stored cart normalization removes non-public fields and is idempotent", () => {
  const raw = JSON.stringify([{ menuItem: dirtyProduct(), quantity: 2, variant_id: 101, selected_variant: dirtyVariant() }])
  const result = sanitizeStored("carts", raw)
  assert.equal(result.status, "changed")
  if (result.status !== "changed") return
  assert.deepEqual(collectInternalKeyPaths(JSON.parse(result.next)), [])
  assert.equal(JSON.parse(result.next)[0].quantity, 2)
  assert.equal(sanitizeStored("carts", result.next).status, "unchanged")
})

test("stored wishlist normalization handles encoded JSON", () => {
  const raw = JSON.stringify(JSON.stringify({ ...dirtyProduct(), selectedVariant: dirtyVariant() }))
  const result = sanitizeStored("wishlists", raw)
  assert.equal(result.status, "changed")
  if (result.status !== "changed") return
  const parsed = JSON.parse(result.next)
  assert.equal(parsed.id, 42)
  assert.equal(parsed.selectedVariant.id, 101)
  assert.deepEqual(collectInternalKeyPaths(parsed), [])
  assert.equal(sanitizeStored("wishlists", result.next).status, "unchanged")
})

test("unreadable stored data and invalid backups are rejected", () => {
  assert.equal(sanitizeStored("carts", "not-json").status, "failed")
  assert.equal(sanitizeStored("carts", JSON.stringify([null])).status, "failed")
  assert.equal(sanitizeStored("wishlists", "[]").status, "failed")
  assert.equal(sanitizeStored("wishlists", null).status, "failed")
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "backup-check-"))
  try {
    const file = path.join(dir, "partial.jsonl")
    fs.writeFileSync(file, JSON.stringify({ type: "header", version: 1 }) + "\n")
    assert.throws(() => readBackup(file))
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
