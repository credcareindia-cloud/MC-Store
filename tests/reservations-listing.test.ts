process.env.JWT_SECRET = "dummy-reservations-test-secret-0123456789"

import test, { beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import ts from "typescript"
import { SignJWT } from "jose"
import * as privilegedSession from "../lib/auth/privileged-session.ts"

const root = path.resolve(import.meta.dirname, "..")
const nativeRequire = createRequire(path.join(root, "package.json"))
const secret = "dummy-reservations-test-secret-0123456789"

type Query = { text: string; values: unknown[] }
let token: string | undefined
let queries: Query[]
let full: boolean

const row = {
  id: 7,
  user_id: 11,
  customer_name: "Synthetic Customer",
  customer_email: "synthetic@example.com",
  customer_phone: "0000000000",
  party_size: 2,
  confirmation_code: "RES123456",
}

async function sql(strings: TemplateStringsArray, ...values: unknown[]) {
  const text = strings.join("?").replace(/\s+/g, " ").trim()
  queries.push({ text, values })
  if (/^CREATE TABLE/i.test(text)) return []
  if (/SELECT COUNT/i.test(text)) return [{ count: full ? 5 : 0 }]
  if (/^INSERT INTO reservations/i.test(text)) {
    return [{ id: row.id, confirmation_code: values[11] }]
  }
  if (/FROM reservations/i.test(text)) return [{ ...row }]
  throw new Error("Unexpected query: " + text)
}

function loadRoute(file: string) {
  const filename = path.join(root, file)
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  }).outputText

  const cookieStore = {
    get: (name: string) => name === "auth-token" && token ? { value: token } : undefined,
  }

  const localRequire = (id: string) => {
    if (id === "next/server") return nativeRequire("next/server")
    if (id === "next/headers") return { cookies: () => cookieStore }
    if (id === "jose") return nativeRequire("jose")
    if (id === "@/lib/database") return { sql }
    if (id === "@/lib/auth/privileged-session") return privilegedSession
    throw new Error("Unexpected module: " + id)
  }
  const mod: { exports: Record<string, any> } = { exports: {} }
  new Function("require", "module", "exports", compiled)(localRequire, mod, mod.exports)
  return mod.exports
}

const route = loadRoute("app/api/reservations/route.ts")

beforeEach(() => {
  token = undefined
  queries = []
  full = false
  process.env.JWT_SECRET = secret
})

async function sign(options: { key?: string; expired?: boolean; noExp?: boolean; alg?: string; payload?: Record<string, unknown> } = {}) {
  const jwt = new SignJWT(options.payload ?? { userId: 11, email: "synthetic@example.com" })
    .setProtectedHeader({ alg: options.alg ?? "HS256" })
  if (!options.noExp) {
    jwt.setExpirationTime(options.expired ? Math.floor(Date.now() / 1000) - 60 : "1h")
  }
  return jwt.sign(new TextEncoder().encode(options.key ?? secret))
}

function collectKeys(value: unknown, out: string[] = []): string[] {
  if (Array.isArray(value)) {
    for (const item of value) collectKeys(item, out)
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value)) {
      out.push(key)
      collectKeys(child, out)
    }
  }
  return out
}

async function assertNoSession(response: Response) {
  assert.equal(response.status, 401)
  const body = await response.json()
  for (const key of collectKeys(body)) {
    assert.doesNotMatch(key, /name|email|phone/i)
  }
  assert.deepEqual(body, { error: "Not authenticated" })
  assert.equal(queries.length, 0)
}

test("GET reservations without a session returns 401", async () => {
  await assertNoSession(await route.GET())
})

test("GET reservations with an invalid or expired session returns 401", async () => {
  const candidates = [
    "invalid-token",
    await sign({ key: "another-dummy-reservations-secret-0123456789" }),
    await sign({ expired: true }),
    await sign({ noExp: true }),
    await sign({ alg: "HS384" }),
    await sign({ payload: {} }),
  ]
  for (const candidate of candidates) {
    token = candidate
    await assertNoSession(await route.GET())
  }
})

test("GET reservations returns 401 when the session configuration is missing", async () => {
  token = await sign()
  delete process.env.JWT_SECRET
  await assertNoSession(await route.GET())
})

test("GET reservations is unavailable for signed-in users and does not query the database", async () => {
  for (const role of ["customer", "admin"]) {
    token = await sign({ payload: { userId: 11, role } })
    const response = await route.GET()
    assert.equal(response.status, 410)
    const body = await response.json()
    for (const key of collectKeys(body)) {
      assert.doesNotMatch(key, /name|email|phone/i)
    }
    assert.equal(typeof body.error, "string")
    assert.equal(queries.length, 0)
  }
})

const validReservation = {
  customerName: "Synthetic Customer",
  customerEmail: "synthetic@example.com",
  customerPhone: "0000000000",
  partySize: 2,
  reservationDate: "2030-01-02",
  reservationTime: "18:30",
  specialRequests: "Synthetic request",
  tablePreference: "none",
  occasion: "none",
}

function post(handlers: Record<string, any>, body: unknown) {
  return handlers.POST(new Request("https://example.com/api/reservations", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  })) as Promise<Response>
}

test("POST reservations creates a reservation for a signed-in user", async () => {
  token = await sign()
  const response = await post(route, { ...validReservation, userId: 99 })
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.success, true)
  assert.equal(body.reservationId, 7)
  assert.match(body.confirmationCode, /^RES\d+$/)
  assert.equal(body.message, "Reservation request submitted successfully! We'll confirm within 24 hours.")
  assert.equal(queries.length, 3)
  assert.deepEqual(queries[1].values, ["2030-01-02", "18:30"])
  assert.match(queries[2].text, /^INSERT INTO reservations/)
  assert.deepEqual(queries[2].values, [
    11, "Synthetic Customer", "synthetic@example.com", "0000000000",
    2, "2030-01-02", "18:30", "Synthetic request", null, null, null,
    body.confirmationCode,
  ])
})

test("POST reservations still supports guest submissions", async () => {
  const response = await post(route, validReservation)
  assert.equal(response.status, 200)
  assert.equal(queries[2].values[0], null)
})

test("POST reservations treats an invalid session as a guest submission as before", async () => {
  token = "invalid-token"
  const response = await post(route, validReservation)
  assert.equal(response.status, 200)
  assert.equal(queries[2].values[0], null)
})

test("POST reservations validates required fields", async () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...validReservation, customerName: "" }, "Customer name and phone are required"],
    [{ ...validReservation, customerPhone: "" }, "Customer name and phone are required"],
    [{ ...validReservation, reservationDate: "" }, "Reservation date and time are required"],
    [{ ...validReservation, reservationTime: "" }, "Reservation date and time are required"],
    [{ ...validReservation, partySize: 0 }, "Valid party size is required"],
  ]
  for (const [body, error] of cases) {
    const response = await post(route, body)
    assert.equal(response.status, 400)
    assert.deepEqual(await response.json(), { error })
  }
  assert.equal(queries.length, 0)
})

test("POST reservations returns 409 when the time slot is full", async () => {
  full = true
  const response = await post(route, validReservation)
  assert.equal(response.status, 409)
  assert.equal(queries.some(q => /^INSERT/.test(q.text)), false)
})

test("GET user reservations remains limited to the signed-in user", async () => {
  const userRoute = loadRoute("app/api/user/reservations/route.ts")
  const anonymous = await userRoute.GET()
  assert.equal(anonymous.status, 401)
  assert.equal(queries.length, 0)

  token = await sign()
  const response = await userRoute.GET()
  assert.equal(response.status, 200)
  assert.match(queries[1].text, /WHERE user_id = \?/)
  assert.deepEqual(queries[1].values, [11])
})
