import test, { after, before, beforeEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import { createRequire } from "node:module"
import { randomBytes } from "node:crypto"
import ts from "typescript"
import { SignJWT, decodeJwt, decodeProtectedHeader, jwtVerify } from "jose"
import * as publicProduct from "../lib/serializers/public-product.ts"
import {
  jwtConfigurationErrorResponse,
  requireJwtSecret,
  resolveStrictJwtSecret,
  verifyJwtPayload,
  verifySessionToken,
} from "../lib/auth/privileged-session.ts"

const root = process.cwd()
const nodeRequire = createRequire(path.join(root, "package.json"))
const originalSecret = process.env.JWT_SECRET
const strongSecret = randomBytes(32).toString("hex")
const retiredSecret = ["your", "secret", "key", "change", "in", "production"].join("-")

const invalidConfigurations: { name: string; value: string | undefined }[] = [
  { name: "unset", value: undefined },
  { name: "empty", value: "" },
  { name: "whitespace", value: "   " },
  { name: "retired default", value: retiredSecret },
  { name: "uppercase retired default", value: retiredSecret.toUpperCase() },
  { name: "replacement value", value: "changeme".repeat(5) },
  { name: "sample value", value: ["default", "secret", "1234567890abcdefghijklmnop"].join("_") },
  { name: "short", value: "Ab3$dE6!gH9@jK2" },
  { name: "one below minimum", value: strongSecret.slice(0, 31) },
  { name: "padded short", value: "   " + strongSecret.slice(0, 20) + "                 " },
  { name: "repeated", value: "a".repeat(64) },
]

function setSecret(value: string | undefined) {
  if (value === undefined) delete process.env.JWT_SECRET
  else process.env.JWT_SECRET = value
}

before(() => setSecret(strongSecret))
beforeEach(() => {
  setSecret(strongSecret)
  dbCalls = 0
  cookieWrites = []
  requestToken = null
})
after(() => setSecret(originalSecret))

let dbCalls = 0
let cookieWrites: { name: string; value: string }[] = []
let requestToken: string | null = null

async function sql() {
  dbCalls++
  return [{
    id: 1,
    email: "user@example.com",
    phone: null,
    name: "Test User",
    role: "admin",
    email_verified: "2026-01-01",
    created_at: "2026-01-01",
    image: null,
    password_hash: "test-hash",
  }]
}

const modules = new Map<string, any>()

function loadRoute(file: string): any {
  if (modules.has(file)) return modules.get(file)
  const filename = path.join(root, file)
  const source = fs.readFileSync(filename, "utf8")
  const output = ts.transpileModule(source, {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2020,
      esModuleInterop: true,
    },
  }).outputText
  const mod = { exports: {} as any }
  const mocks: Record<string, any> = {
    "@/lib/database": { sql },
    "@/lib/auth/privileged-session": {
      jwtConfigurationErrorResponse,
      requireJwtSecret,
      verifyJwtPayload,
    },
    "next/headers": {
      cookies: async () => ({
        get: (name: string) => name === "auth-token" && requestToken ? { value: requestToken } : undefined,
        set: (name: string, value: string) => { cookieWrites.push({ name, value }) },
      }),
    },
    "next/server": { NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) } },
    "bcryptjs": { compare: async () => true },
    "nodemailer": { createTransport: () => ({ sendMail: async () => { throw new Error("Mail disabled in tests") } }) },
    "@/lib/returns-schema": { ensureReturnTablesExist: async () => {} },
    "@/lib/serializers/public-product": publicProduct,
  }
  const localRequire = (name: string) => {
    if (name in mocks) {
      const value = mocks[name]
      if (name === "bcryptjs" || name === "nodemailer") return { __esModule: true, default: value, ...value }
      return value
    }
    if (["jose", "crypto", "node:crypto"].includes(name)) return nodeRequire(name)
    if (name.startsWith("@/") || name.startsWith(".")) {
      // Unrelated dependencies must not perform I/O during isolated route tests.
      return new Proxy({}, { get: () => () => { throw new Error("Unexpected dependency call: " + name) } })
    }
    throw new Error("Unexpected test import: " + name)
  }
  const context = vm.createContext({
    module: mod,
    exports: mod.exports,
    require: localRequire,
    process,
    console: { log() {}, error() {}, warn() {}, info() {} },
    Buffer,
    TextEncoder,
    TextDecoder,
    URL,
    URLSearchParams,
    Request,
    Response,
    Headers,
    setTimeout,
    clearTimeout,
    fetch: async () => { throw new Error("Network disabled in tests") },
  })
  vm.runInContext(output, context, { filename })
  modules.set(file, mod.exports)
  return mod.exports
}

function listFiles(dir = ""): string[] {
  const absolute = path.join(root, dir)
  const files: string[] = []
  for (const entry of fs.readdirSync(absolute, { withFileTypes: true })) {
    if ([".git", "node_modules", ".next", ".vercel", ".git"].includes(entry.name)) continue
    const relative = path.join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(relative))
    else if (entry.isFile()) files.push(relative.split(path.sep).join("/"))
  }
  return files
}

const authRoutes = listFiles("app/api").filter(
  (file) => /\/route\.ts$/.test(file) && fs.readFileSync(path.join(root, file), "utf8").includes("jwtConfigurationErrorResponse")
)

function request(method: string) {
  return new Request("http://localhost/api/test", {
    method,
    headers: {
      "content-type": "application/json",
      cookie: requestToken ? "auth-token=" + requestToken : "",
    },
    ...(method === "GET" || method === "HEAD" ? {} : {
      body: JSON.stringify({ email: "user@example.com", password: "test-password" }),
    }),
  })
}

test("missing auth configuration throws and returns a generic 500", async () => {
  setSecret(undefined)
  assert.equal(resolveStrictJwtSecret(), null)
  assert.throws(() => requireJwtSecret(), /Authentication service is unavailable/)
  const response = jwtConfigurationErrorResponse()
  assert.ok(response)
  assert.equal(response.status, 500)
  assert.deepEqual(await response.json(), { error: "Authentication service is unavailable" })
})

test("auth configuration rejects known default values", () => {
  for (const value of [
    retiredSecret,
    retiredSecret.toUpperCase(),
    "  " + retiredSecret + "  ",
    ["your", "jwt", "secret", "0123456789abcdefghijklmnop"].join("-"),
    ["change", "me"].join("") + "-0123456789abcdefghijklmnop",
    "changeme",
    "secret",
  ]) {
    setSecret(value)
    assert.equal(resolveStrictJwtSecret(value), null)
    assert.throws(() => requireJwtSecret())
  }
})

test("auth configuration rejects short and repetitive values", () => {
  for (const value of ["", " ", "short", strongSecret.slice(0, 31), "  " + strongSecret.slice(0, 31) + "  ", "x".repeat(64)]) {
    setSecret(value)
    assert.equal(resolveStrictJwtSecret(value), null)
    assert.throws(() => requireJwtSecret())
  }
})

test("valid auth configuration supports signing and verification", async () => {
  const key = requireJwtSecret()
  assert.equal(jwtConfigurationErrorResponse(), null)
  assert.ok(resolveStrictJwtSecret(strongSecret.slice(0, 32)))
  const token = await new SignJWT({ userId: 1, role: "admin" })
    .setProtectedHeader({ alg: "HS256" })
    .setExpirationTime("1h")
    .sign(key)
  const { payload } = await jwtVerify(token, key)
  assert.equal(payload.userId, 1)
  assert.deepEqual(await verifySessionToken(token), { userId: 1, role: "admin" })
  assert.equal((await verifyJwtPayload(token)).userId, 1)
  await assert.rejects(() => jwtVerify(token, new TextEncoder().encode(randomBytes(32).toString("hex"))))

  setSecret(undefined)
  assert.equal(await verifySessionToken(token), null)
})

test("all auth route handlers return 500 before side effects for invalid configuration", async () => {
  assert.ok(authRoutes.length >= 17)
  let checked = 0
  for (const file of authRoutes) {
    const route = loadRoute(file)
    const source = fs.readFileSync(path.join(root, file), "utf8")
    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    for (const statement of sf.statements) {
      if (!ts.isFunctionDeclaration(statement) || !statement.name) continue
      const method = statement.name.text
      if (!["GET", "POST", "PUT", "PATCH", "DELETE"].includes(method)) continue
      if (!statement.body?.getText(sf).includes("jwtConfigurationErrorResponse()")) continue
      for (const config of invalidConfigurations) {
        setSecret(config.value)
        requestToken = "test-token"
        const response: Response = await route[method](request(method), { params: Promise.resolve({ id: "1" }) })
        const label = file + " " + method + " (" + config.name + ")"
        assert.equal(response.status, 500, label)
        assert.deepEqual(await response.json(), { error: "Authentication service is unavailable" }, label)
        checked++
      }
    }
  }
  assert.equal(checked, 24 * invalidConfigurations.length)
  assert.equal(dbCalls, 0)
  assert.equal(cookieWrites.length, 0)
})

test("login and session routes work with valid configuration", async () => {
  const login = loadRoute("app/api/auth/login/route.ts")
  const loggedIn: Response = await login.POST(request("POST"))
  assert.equal(loggedIn.status, 200)
  assert.equal(cookieWrites.length, 1)
  assert.equal(cookieWrites[0].name, "auth-token")
  requestToken = cookieWrites[0].value

  const me = loadRoute("app/api/auth/me/route.ts")
  const current: Response = await me.GET()
  assert.equal(current.status, 200)
  assert.equal(((await current.json()) as any).user.id, 1)

  const cart = loadRoute("app/api/cart/route.ts")
  assert.equal((await cart.GET(request("GET"))).status, 200)
  const wishlist = loadRoute("app/api/wishlist/route.ts")
  assert.equal((await wishlist.GET(request("GET"))).status, 200)

  requestToken = await new SignJWT({ userId: 1 })
    .setProtectedHeader({ alg: "HS256" })
    .sign(new TextEncoder().encode(retiredSecret))
  assert.equal((await me.GET()).status, 401)
  assert.equal((await cart.GET(request("GET"))).status, 401)
})

const tokenCases: {
  name: string
  alg: string
  expiration: "valid" | "missing" | "expired"
  status: number
}[] = [
  { name: "HS384-signed token", alg: "HS384", expiration: "valid", status: 401 },
  { name: "token without expiration", alg: "HS256", expiration: "missing", status: 401 },
  { name: "expired token", alg: "HS256", expiration: "expired", status: 401 },
  { name: "valid HS256 token with expiration", alg: "HS256", expiration: "valid", status: 200 },
]

for (const c of tokenCases) {
  test("session and cart routes handle " + c.name, async () => {
    const now = Math.floor(Date.now() / 1000)
    const builder = new SignJWT({ userId: 1, role: "admin", email: "user@example.com" })
      .setProtectedHeader({ alg: c.alg })
    if (c.expiration === "valid") builder.setExpirationTime(now + 3600)
    if (c.expiration === "expired") builder.setExpirationTime(now - 3600)
    requestToken = await builder.sign(requireJwtSecret())

    for (const file of ["app/api/auth/me/route.ts", "app/api/cart/route.ts"]) {
      dbCalls = 0
      const response: Response = await loadRoute(file).GET(request("GET"))
      assert.equal(response.status, c.status, file + ": " + c.name)
      if (c.status === 401) assert.equal(dbCalls, 0, file + " must not access data for an invalid token")
      else assert.ok(dbCalls > 0, file)
    }

    const actor = await verifySessionToken(requestToken)
    if (c.status === 200) assert.deepEqual(actor, { userId: 1, role: "admin" })
    else assert.equal(actor, null)
  })
}

test("login issues an HS256 token valid for seven days", async () => {
  const beforeLogin = Math.floor(Date.now() / 1000)
  const response: Response = await loadRoute("app/api/auth/login/route.ts").POST(request("POST"))
  assert.equal(response.status, 200)
  const token = cookieWrites[0].value
  assert.equal(decodeProtectedHeader(token).alg, "HS256")
  const payload = decodeJwt(token)
  assert.equal(typeof payload.exp, "number")
  const duration = 7 * 24 * 60 * 60
  assert.ok(payload.exp! >= beforeLogin + duration)
  assert.ok(payload.exp! <= Math.floor(Date.now() / 1000) + duration)

  for (const name of ["login", "register", "verify-otp"]) {
    const source = fs.readFileSync(path.join(root, "app/api/auth", name, "route.ts"), "utf8")
    assert.match(source, /\.setProtectedHeader\(\{ alg: "HS256" \}\)\s*\.setExpirationTime\("7d"\)\s*\.sign\(requireJwtSecret\(\)\)/, name)
  }
})

test("source contains no retired default auth values or alternative secret configuration", () => {
  const prefix = ["your", "secret", "key"].join("-")
  const expected = "lib/auth/privileged-session.ts"
  for (const file of listFiles()) {
    if (["package-lock.json", "pnpm-lock.yaml"].includes(file)) continue
    if (!/\.(?:[cm]?[jt]sx?|json|mjs|ya?ml|md)$/.test(file)) continue
    const source = fs.readFileSync(path.join(root, file), "utf8")
    assert.equal(source.toLowerCase().includes(prefix), false, file + " contains a retired auth value")
    if (file.startsWith("tests/") || file === expected) continue
    if (!/^(app|lib|components|hooks|scripts)\/|^middleware\.ts$/.test(file)) continue
    if (!/\.(?:[cm]?[jt]sx?)$/.test(file)) continue
    assert.equal(/\bJWT_SECRET\b/.test(source), false, file + " must use the centralized auth configuration")
    assert.equal(/(?:AUTH_SECRET|NEXTAUTH_SECRET|JWT_KEY)\s*(?:\|\||\?\?)/.test(source), false, file)

    const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true)
    function visit(node: ts.Node) {
      if (ts.isCallExpression(node)) {
        const callee = node.expression.getText(sf)
        if (callee === "jwtVerify" || /\.verify$/.test(callee) && callee.startsWith("jwt")) {
          assert.fail(file + " must use the shared session verification helper")
        } else if (ts.isPropertyAccessExpression(node.expression) && node.expression.name.text === "sign" && source.includes("SignJWT")) {
          assert.equal(node.arguments[0]?.getText(sf), "requireJwtSecret()", file)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(sf)
  }
})
