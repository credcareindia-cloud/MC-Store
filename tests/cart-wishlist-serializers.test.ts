import test from "node:test"
import assert from "node:assert/strict"
import { SignJWT } from "jose"
import { collectInternalKeyPaths, dirtyProduct, dirtyVariant } from "../tests/helpers/fixtures.ts"
import { dbState } from "../tests/mocks/database.mock.ts"

const DUMMY_SECRET = "dummy-route-test-secret-value-0123456789"
process.env.JWT_SECRET = DUMMY_SECRET

function assertNoInternalKeys(body: unknown, label: string) {
  const hits = collectInternalKeyPaths(body)
  assert.deepEqual(hits, [], label + " returned internal keys: " + hits.join(", "))
}

async function authCookie(): Promise<string> {
  const token = await new SignJWT({ userId: 7, role: "customer" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(new TextEncoder().encode(DUMMY_SECRET))
  return "auth-token=" + token
}

test("wishlist read and write keep stored snapshots to public fields at every depth", async () => {
  const route = await import("../app/api/wishlist/route.ts")
  dbState.wishlist = []
  const snapshot = { ...dirtyProduct(), selectedVariant: dirtyVariant() }
  const post = await route.POST(new Request("http://localhost/api/wishlist", {
    method: "POST",
    headers: { cookie: await authCookie(), "content-type": "application/json" },
    body: JSON.stringify({ product: snapshot }),
  }) as never)
  assert.equal(post.status, 200)
  assert.equal(dbState.wishlist.length, 1)
  assertNoInternalKeys(dbState.wishlist, "wishlist stored snapshot")

  dbState.wishlist = [snapshot]
  const get = await route.GET(new Request("http://localhost/api/wishlist", {
    headers: { cookie: await authCookie() },
  }) as never)
  assert.equal(get.status, 200)
  const body = await get.json()
  assertNoInternalKeys(body, "wishlist response")
})

test("cart read and write keep stored items to public fields at every depth", async () => {
  const route = await import("../app/api/cart/route.ts")
  const cart = [{
    menuItem: dirtyProduct(),
    quantity: 1,
    variant_id: 101,
    selected_variant: dirtyVariant(),
  }]
  dbState.cart = []
  const post = await route.POST(new Request("http://localhost/api/cart", {
    method: "POST",
    headers: { cookie: await authCookie(), "content-type": "application/json" },
    body: JSON.stringify({ cart, selectedCurrency: "AED" }),
  }) as never)
  assert.equal(post.status, 200)
  assertNoInternalKeys(dbState.cart, "cart stored snapshot")

  dbState.cart = cart
  const get = await route.GET(new Request("http://localhost/api/cart", {
    headers: { cookie: await authCookie() },
  }) as never)
  assert.equal(get.status, 200)
  const body = await get.json()
  assertNoInternalKeys(body, "cart response")
})
