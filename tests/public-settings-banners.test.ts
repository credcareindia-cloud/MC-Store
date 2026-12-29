import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import ts from "typescript"

const root = process.cwd()

// Load the route under test with isolated, in-memory dependencies.
function load(file: string, deps: Record<string, unknown>, env: Record<string, string | undefined> = {}): any {
  const source = fs.readFileSync(path.join(root, file), "utf8")
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
    fileName: file,
  })
  const mod = { exports: {} as any }
  const requireDep = (name: string) => {
    if (name in deps) return deps[name]
    throw new Error("Unexpected test dependency: " + name)
  }
  vm.runInThisContext("(function (require, module, exports, process, console) {\n" + outputText + "\n})", {
    filename: file,
  })(requireDep, mod, mod.exports, { env }, { log() {}, error() {} })
  return mod.exports
}

const nextServer = {
  NextResponse: {
    json(body: unknown, init?: ResponseInit) {
      return Response.json(body, init)
    },
  },
}

const publicSettings: Record<string, string> = {
  restaurant_name: "Example Store",
  restaurant_logo: "/logo.png",
  currency_symbol: "₹",
  phone: "0000000000",
  email: "store@example.com",
  social_facebook: "https://example.com/facebook",
  social_instagram: "https://example.com/instagram",
}

function settingsRoute(rows: Record<string, unknown>[], fail = false) {
  const calls: { text: string; values: unknown[] }[] = []
  const sql = async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?").replace(/\s+/g, " ").trim()
    calls.push({ text, values })
    if (fail) throw new Error("Synthetic database error")
    if (/^SELECT/i.test(text)) return rows
    return []
  }
  const route = load("app/api/settings/route.ts", {
    "next/server": nextServer,
    "@/lib/database": { sql },
  })
  return { route, calls }
}

test("GET /api/settings returns only public storefront settings", async () => {
  const other = {
    unknown_setting: "unknown-value",
    internal_setting: "internal-value",
    active_razorpay_account: "1",
    integration_configuration: "internal-configuration",
    currency_code: "INR",
    opening_hours: "{}",
    RESTAURANT_NAME: "unexpected variant",
    constructor: "unexpected",
  }
  const rows = Object.entries({ ...publicSettings, ...other }).map(([key, value]) => ({ key, value }))
  rows.push({ key: "__proto__", value: "unexpected" })
  const { route, calls } = settingsRoute(rows)
  const res: Response = await route.GET()
  assert.equal(res.status, 200)
  assert.deepEqual(await res.json(), publicSettings)

  const select = calls.find((call) => /^SELECT/i.test(call.text))
  assert.ok(select)
  assert.match(select.text, /WHERE key = ANY/)
  assert.deepEqual(select.values[0], Object.keys(publicSettings))
})

test("GET /api/settings caches successful responses and does not cache errors", async () => {
  const ok: Response = await settingsRoute([{ key: "restaurant_name", value: "Example Store" }]).route.GET()
  assert.match(ok.headers.get("Cache-Control") || "", /public/)
  assert.deepEqual(await ok.json(), { restaurant_name: "Example Store" })

  const failed: Response = await settingsRoute([], true).route.GET()
  assert.equal(failed.status, 500)
  assert.equal(failed.headers.get("Cache-Control"), "no-store")
})

async function bannersResponse(rows: Record<string, unknown>[], fail = false): Promise<Response> {
  const route = load("app/api/ecommerce-banners/route.ts", {
    "next/server": nextServer,
    "@/lib/db": {
      query: async () => {
        if (fail) throw new Error("Synthetic database error")
        return rows
      },
    },
  })
  return route.GET()
}

function allKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) allKeys(item, out)
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      out.push(key)
      allKeys(item, out)
    }
  }
  return out
}

test("GET /api/ecommerce-banners returns only banner display fields", async () => {
  const metadata = {
    images: [
      "/one.jpg",
      { url: "/two.jpg", device_id: 7, notes: "nested-internal-value" },
      { imageUrl: "/three.jpg" },
      { src: "/four.jpg" },
      null,
    ],
    imageUrl: "/fallback.jpg",
    badgeText: "New",
    subtitle: "Subtitle",
    ctaText: "Explore",
    highlights: ["First highlight", "Second highlight"],
    themeColor: "red",
    selectedProductIds: [1, 2],
    extra: { value: "nested-internal-value" },
  }
  const row = {
    id: 3,
    device_id: 9,
    category: "ecommerce_banner",
    name: "Example banner",
    notes: "Displayed banner description",
    website: "/products",
    is_active: true,
    sort_order: 1,
    extra_column: "extra-value",
  }
  const res = await bannersResponse([
    { ...row, metadata },
    { ...row, id: 4, metadata: JSON.stringify(metadata) },
  ])
  assert.equal(res.status, 200)
  const body = await res.json()
  const expected = {
    id: 3,
    name: "Example banner",
    description: "Displayed banner description",
    website: "/products",
    images: ["/one.jpg", "/two.jpg", "/three.jpg", "/four.jpg"],
    label: "New",
    ctaText: "Explore",
    highlight: "First highlight",
  }
  assert.deepEqual(body, [expected, { ...expected, id: 4 }])
  for (const key of ["device_id", "notes", "metadata"]) {
    assert.equal(allKeys(body).includes(key), false, key)
  }
  assert.equal(JSON.stringify(body).includes("nested-internal-value"), false)
  assert.match(res.headers.get("Cache-Control") || "", /public/)
})

test("GET /api/ecommerce-banners supports fallback images and empty display data", async () => {
  const res = await bannersResponse([
    {
      id: 1,
      name: "Fallback",
      notes: null,
      website: null,
      metadata: { images: [], imageUrl: "/fallback.jpg", subtitle: "Subtitle" },
    },
    { id: 2, name: "Invalid", notes: null, website: null, metadata: "{invalid" },
    { id: 3, name: "Empty", notes: null, website: null, metadata: null },
    {
      id: 4,
      name: "Nested",
      notes: { value: "nested-internal-value" },
      website: null,
      metadata: {
        images: [{ url: { value: "nested-internal-value" } }],
        badgeText: { value: "nested-internal-value" },
        ctaText: ["nested-internal-value"],
        highlights: [{ value: "nested-internal-value" }],
      },
    },
  ])
  const body = await res.json()
  assert.deepEqual(body[0].images, ["/fallback.jpg"])
  assert.equal(body[0].label, "Subtitle")
  for (const banner of body.slice(1)) {
    assert.deepEqual(banner.images, [])
    assert.equal(banner.label, null)
    assert.equal(banner.description, null)
    for (const key of ["device_id", "notes", "metadata"]) {
      assert.equal(allKeys(banner).includes(key), false, key)
    }
  }
  assert.equal(JSON.stringify(body).includes("nested-internal-value"), false)

  const failed = await bannersResponse([], true)
  assert.equal(failed.status, 500)
  assert.equal(failed.headers.get("Cache-Control"), "no-store")
})

function database(env: Record<string, string | undefined>) {
  const pools: Record<string, unknown>[] = []
  class Pool {
    constructor(options: Record<string, unknown>) {
      pools.push(options)
    }
    on() {}
    async query() {
      return { rows: [{ ok: 1 }] }
    }
    async connect() {
      throw new Error("Synthetic connection unavailable")
    }
  }
  return { db: load("lib/db.ts", { pg: { Pool } }, env), pools }
}

test("database module loads without DATABASE_URL and throws on first use", async () => {
  for (const env of [{}, { DATABASE_URL: "" }, { DATABASE_URL: "   " }]) {
    const { db, pools } = database(env)
    assert.equal(pools.length, 0)
    assert.throws(() => db.getPool(), /DATABASE_URL is not set/)
    await assert.rejects(db.query("SELECT 1"), /DATABASE_URL is not set/)
    await assert.rejects(db.withTransaction(async () => {}), /DATABASE_URL is not set/)
    assert.equal(pools.length, 0)
  }
})

test("database module uses the configured DATABASE_URL", async () => {
  const url = "postgresql://dummy:dummy@localhost:5432/dummy_db"
  const { db, pools } = database({ DATABASE_URL: url })
  assert.deepEqual(await db.query("SELECT 1"), [{ ok: 1 }])
  assert.equal(pools.length, 1)
  assert.equal(pools[0].connectionString, url)
})
