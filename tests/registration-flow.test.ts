import test, { beforeEach, afterEach } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import vm from "node:vm"
import crypto, { randomBytes } from "node:crypto"
import { createRequire } from "node:module"
import ts from "typescript"
import bcrypt from "bcryptjs"
import { PHONE_SIGNUP_ENABLED } from "../lib/config/signup.ts"

const root = process.cwd()
const nodeRequire = createRequire(path.join(root, "package.json"))
const originalSecret = process.env.JWT_SECRET

type Row = Record<string, any>
type CookieOptions = Record<string, any>

let users: Row[] = []
let otps: Row[] = []
let pending: Row[] = []
let nextId = 1
let migrationApplied = true
let sentCodes = new Map<string, string>()
let activeBrowser: Browser

class Browser {
  jar = new Map<string, string>()
  writes: { name: string; value: string; options: CookieOptions }[] = []

  sessionWrites() {
    return this.writes.filter(w => w.name === "auth-token" && w.value)
  }
}

function same(a: unknown, b: unknown) {
  return String(a ?? "").toLowerCase() === String(b ?? "").toLowerCase()
}

function missingTable(): never {
  throw Object.assign(new Error('relation "pending_registrations" does not exist'), { code: "42P01" })
}

async function query(text: string, p: any[]): Promise<Row[]> {
  const q = text.replace(/\s+/g, " ").trim()
  if (/^(CREATE TABLE|ALTER TABLE)/.test(q)) return []
  if (q.includes("pending_registrations") && !migrationApplied) missingTable()

  if (q.startsWith("SELECT") && q.includes("FROM pending_registrations LIMIT 0")) return []

  if (q === "DELETE FROM pending_registrations WHERE expires_at <= NOW()") {
    pending = pending.filter(r => r.expires_at > Date.now())
    return []
  }

  if (q.startsWith("INSERT INTO pending_registrations")) {
    const [user_id, email, session_hash, name, password_hash, seconds] = p
    pending.push({ id: nextId++, user_id, email, session_hash, name, password_hash, expires_at: Date.now() + seconds * 1000 })
    return []
  }

  if (q.startsWith("DELETE FROM pending_registrations WHERE user_id")) {
    const keep = new Set(pending.filter(r => r.user_id === p[1]).sort((a, b) => b.id - a.id).slice(0, 5).map(r => r.id))
    pending = pending.filter(r => r.user_id !== p[0] || keep.has(r.id))
    return []
  }

  if (q.startsWith("SELECT name, password_hash FROM pending_registrations")) {
    return pending
      .filter(r => r.user_id === p[0] && same(r.email, p[1]) && r.expires_at > Date.now())
      .sort((a, b) => b.id - a.id)
      .slice(0, 5)
  }

  if (q.startsWith("SELECT") && q.includes("FROM users WHERE LOWER(email) = LOWER($1)")) {
    return users
      .filter(u => same(u.email, p[0]))
      .filter(u => !q.includes("AND email_verified IS NULL") || !u.email_verified)
      .map(u => ({ ...u }))
  }

  if (q === "SELECT id FROM users WHERE phone = $1") {
    return users.filter(u => u.phone === p[0]).map(u => ({ id: u.id }))
  }

  if (q.startsWith("SELECT") && q.includes("FROM users WHERE phone = $1")) {
    return users.filter(u => u.phone === p[0]).map(u => ({ ...u }))
  }

  if (q.startsWith("SELECT id, reset_token_expiry FROM users")) {
    return users.filter(u => u.reset_token === p[0] && u.reset_token_expiry > Date.now())
  }

  if (q.startsWith("INSERT INTO users")) {
    let row: Row
    if (q.includes("(email, phone, name, password_hash, email_verified)")) {
      row = { email: p[0], phone: q.includes("VALUES ($1, NULL, $2, NULL, NULL)") ? null : p[1], name: p[2], password_hash: q.includes("VALUES ($1, NULL, $2, NULL, NULL)") ? null : p[3], email_verified: q.includes("CURRENT_TIMESTAMP") ? new Date() : null }
    } else if (q.includes("(email, name, email_verified)")) {
      row = { email: p[0], phone: null, name: p[1], password_hash: null, email_verified: new Date() }
    } else {
      throw new Error("Unexpected insert: " + q)
    }
    if (row.email && users.some(u => u.email === row.email)) throw new Error("Duplicate email")
    row = { id: nextId++, created_at: new Date(), image: null, ...row }
    users.push(row)
    return [{ ...row }]
  }

  if (q.startsWith("WITH pending AS") && q.includes("UPDATE users u")) {
    const [sessionHash, pendingUser, pendingEmail, name, userId, email] = p
    assert.match(q, /WHEN u\.email_verified IS NOT NULL THEN u\.password_hash ELSE \(SELECT password_hash FROM pending\)/)
    const user = users.find(u => u.id === userId && same(u.email, email))
    if (!user) return []
    const match = pending.find(r =>
      r.session_hash === sessionHash && r.user_id === pendingUser &&
      same(r.email, pendingEmail) && r.expires_at > Date.now())
    if (!user.email_verified) {
      user.password_hash = match?.password_hash ?? null
      user.name = name ?? match?.name ?? user.name
    } else {
      user.name = name ?? user.name
    }
    user.email_verified = user.email_verified ?? new Date()
    pending = pending.filter(r => r.user_id !== user.id)
    return [{ ...user }]
  }

  if (q.startsWith("WITH updated AS") && q.includes("reset_token = NULL")) {
    const [passwordHash, userId, tokenHash] = p
    const user = users.find(u => u.id === userId && u.reset_token === tokenHash && u.reset_token_expiry > Date.now())
    if (!user) return []
    user.password_hash = passwordHash
    if (user.email !== null) user.email_verified = user.email_verified ?? new Date()
    user.reset_token = null
    user.reset_token_expiry = null
    pending = pending.filter(r => r.user_id !== user.id)
    return [{ id: user.id }]
  }

  if (q.startsWith("DELETE FROM user_otps WHERE LOWER(email)")) {
    otps = otps.filter(o => !same(o.email, p[0]))
    return []
  }

  if (q.startsWith("DELETE FROM user_otps WHERE id")) {
    const removed = otps.filter(o => o.id === p[0] && (!q.includes("expires_at") || (!o.is_used && o.expires_at > Date.now())))
    otps = otps.filter(o => !removed.includes(o))
    return removed
  }

  if (q.startsWith("INSERT INTO user_otps")) {
    otps.push({ id: nextId++, email: p[0], otp_hash: p[1], attempts: 0, expires_at: Date.now() + p[2], is_used: false, created_at: new Date(0) })
    return []
  }

  if (q.startsWith("SELECT") && q.includes("FROM user_otps")) {
    return otps.filter(o => same(o.email, p[0]) && (!q.includes("expires_at > NOW()") || (o.expires_at > Date.now() && !o.is_used)))
      .sort((a, b) => b.id - a.id).slice(0, 1)
  }

  if (q.startsWith("UPDATE user_otps SET attempts")) {
    const otp = otps.find(o => o.id === p[0])
    if (otp) otp.attempts++
    return []
  }

  throw new Error("Unexpected query: " + q)
}

const sql: any = (strings: TemplateStringsArray, ...values: any[]) => {
  let text = ""
  strings.forEach((s, i) => {
    text += s
    if (i < values.length) text += "$" + (i + 1)
  })
  return query(text, values)
}

let cache = new Map<string, any>()

function load(file: string): any {
  const filename = path.isAbsolute(file) ? file : path.join(root, file)
  if (cache.has(filename)) return cache.get(filename)
  const output = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
  }).outputText
  const mod = { exports: {} as any }
  cache.set(filename, mod.exports)

  const fastBcrypt = {
    hash: (value: string) => bcrypt.hash(value, 4),
    compare: (value: string, hash: string) => bcrypt.compare(value, hash),
  }

  const localRequire = (name: string): any => {
    if (name === "@/lib/database") return { sql }
    if (name === "next/headers") {
      return {
        cookies: async () => {
          const browser = activeBrowser
          return {
            get: (key: string) => browser.jar.has(key) ? { name: key, value: browser.jar.get(key) } : undefined,
            set: (key: string, value: string, options: CookieOptions) => {
              browser.writes.push({ name: key, value, options })
              if (!value || options.maxAge === 0) browser.jar.delete(key)
              else browser.jar.set(key, value)
            },
          }
        },
      }
    }
    if (name === "next/server") return { NextResponse: { json: (body: unknown, init?: ResponseInit) => Response.json(body, init) } }
    if (name === "bcryptjs") return { __esModule: true, default: fastBcrypt, ...fastBcrypt }
    if (name === "@/lib/site-contact") return { SITE_PHONE_DISPLAY: "000", SITE_PHONE_E164: "+000" }
    if (name === "nodemailer") {
      const mailer = {
        createTransport: () => ({
          sendMail: async (message: any) => {
            const code = String(message.html).match(/>\s*(\d{6})\s*</)?.[1]
            assert.ok(code, "verification email contains a code")
            sentCodes.set(String(message.to).toLowerCase(), code!)
          },
        }),
      }
      return { __esModule: true, default: mailer, ...mailer }
    }
    if (name.startsWith("@/")) return load(name.slice(2) + ".ts")
    if (name.startsWith(".")) return load(path.resolve(path.dirname(filename), name) + ".ts")
    return nodeRequire(name)
  }

  vm.runInNewContext(output, {
    module: mod,
    exports: mod.exports,
    require: localRequire,
    process,
    console: { log() {}, error() {}, warn() {}, info() {} },
    Buffer,
    TextEncoder,
    TextDecoder,
    Date,
    URL,
    Request,
    Response,
    Headers,
  }, { filename })
  return mod.exports
}

async function call(browser: Browser, route: string, body: Record<string, unknown>) {
  activeBrowser = browser
  const handler = load("app/api/auth/" + route + "/route.ts").POST
  const response: Response = await handler(new Request("http://localhost/api/auth/" + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  }))
  return { status: response.status, data: await response.json() as any, setCookie: response.headers.get("set-cookie") }
}

const EMAIL = "customer@example.com"
const FIRST = "first-password-123"
const SECOND = "second-password-456"

function register(browser: Browser, password = FIRST, name = "Customer", email = EMAIL) {
  return call(browser, "register", { name, identifier: email, password })
}

function verify(browser: Browser, email = EMAIL, otp?: string) {
  return call(browser, "verify-otp", { email, otp: otp ?? sentCodes.get(email.toLowerCase()) })
}

async function matches(password: string) {
  const hash = users[0]?.password_hash
  return !!hash && await bcrypt.compare(password, hash)
}

beforeEach(() => {
  process.env.JWT_SECRET = randomBytes(32).toString("hex")
  users = []
  otps = []
  pending = []
  nextId = 1
  migrationApplied = true
  sentCodes = new Map()
  cache = new Map()
})

afterEach(() => {
  if (originalSecret === undefined) delete process.env.JWT_SECRET
  else process.env.JWT_SECRET = originalSecret
})

test("same-session registration and verification retains the chosen password", async () => {
  const browser = new Browser()
  const registered = await register(browser)
  assert.equal(registered.status, 200)
  assert.deepEqual(registered.data, { success: true, requiresVerification: true, email: EMAIL })

  const cookie = browser.writes.find(w => w.name === "registration-session")!
  assert.ok(cookie)
  assert.equal(cookie.options.httpOnly, true)
  assert.equal(cookie.options.sameSite, "lax")
  assert.equal(cookie.options.maxAge, 1800)
  assert.equal(browser.sessionWrites().length, 0)
  assert.equal(users[0].password_hash, null)

  const verified = await verify(browser)
  assert.equal(verified.status, 200)
  assert.equal(await matches(FIRST), true)
  assert.ok(users[0].email_verified)
  assert.equal(browser.sessionWrites().length, 1)
  assert.equal(browser.jar.has("registration-session"), false)
  assert.equal(pending.length, 0)
  assert.equal(verified.data.user.password_hash, undefined)

  const loggedIn = await call(new Browser(), "login", { identifier: EMAIL, password: FIRST })
  assert.equal(loggedIn.status, 200)
})

test("a password from another registration session is cleared when the owner verifies", async () => {
  const first = new Browser()
  const owner = new Browser()
  await register(first, FIRST)

  const verified = await verify(owner)
  assert.equal(verified.status, 200)
  assert.equal(users[0].password_hash, null)
  assert.equal(verified.data.requiresPasswordSetup, true)
  assert.equal(first.sessionWrites().length, 0)
  assert.equal(pending.length, 0)

  const login = await call(first, "login", { identifier: EMAIL, password: FIRST })
  assert.equal(login.status, 401)
})

test("repeated registration never replaces the password of the verifying session", async () => {
  const owner = new Browser()
  const other = new Browser()
  const a = await register(owner, FIRST, "Owner")
  const b = await register(other, SECOND, "Other")
  assert.equal(a.status, b.status)
  assert.deepEqual(a.data, b.data)

  // Resending a code preserves the original registration session.
  assert.equal((await call(owner, "send-otp", { email: EMAIL })).status, 200)
  assert.equal((await verify(owner)).status, 200)
  assert.equal(await matches(FIRST), true)
  assert.equal(await matches(SECOND), false)
  assert.equal(users[0].name, "Owner")
})

test("the owner can register again and retain a password chosen after an earlier registration", async () => {
  const other = new Browser()
  const owner = new Browser()
  await register(other, SECOND)
  await register(owner, FIRST)
  assert.equal((await verify(owner)).status, 200)
  assert.equal(await matches(FIRST), true)
  assert.equal(await matches(SECOND), false)
})

test("registration cannot change a verified account password", async () => {
  const owner = new Browser()
  await register(owner, FIRST)
  await verify(owner)
  const before = { ...users[0] }

  const other = new Browser()
  const result = await register(other, SECOND, "Other")
  assert.equal(result.status, 400)
  assert.deepEqual(result.data, { error: "An account with this email already exists" })
  assert.deepEqual(users[0], before)
  assert.equal(pending.length, 0)

  // Signing in to an existing verified account with an email code preserves its password.
  await call(other, "send-otp", { email: EMAIL })
  const result2 = await verify(other)
  assert.equal(result2.status, 200)
  assert.equal(await matches(FIRST), true)
  assert.equal(result2.data.requiresPasswordSetup, undefined)
})

test("no login session is issued before successful email verification", async () => {
  const browser = new Browser()
  await register(browser)
  const wrong = sentCodes.get(EMAIL) === "000000" ? "111111" : "000000"
  assert.equal((await verify(browser, EMAIL, wrong)).status, 400)

  const login = await call(new Browser(), "login", { identifier: EMAIL, password: FIRST })
  assert.equal(login.status, 403)
  assert.equal(login.data.requiresVerification, true)

  const returning = new Browser()
  assert.equal((await call(returning, "login", { identifier: EMAIL, password: FIRST })).status, 403)
  assert.equal(browser.sessionWrites().length, 0)
  assert.equal(returning.sessionWrites().length, 0)
  assert.equal(login.data.user, undefined)
  assert.equal(users[0].email_verified, null)
})

test("confirming a pending password through login binds it to that verification session", async () => {
  await register(new Browser(), FIRST)
  const returning = new Browser()
  const login = await call(returning, "login", { identifier: EMAIL, password: FIRST })
  assert.equal(login.status, 403)
  assert.equal(returning.sessionWrites().length, 0)
  assert.equal((await verify(returning)).status, 200)
  assert.equal(await matches(FIRST), true)
})

test("modified, expired, or mismatched registration sessions do not retain a password", async () => {
  for (const mode of ["modified", "expired-cookie", "expired-record", "different-email"]) {
    users = []
    otps = []
    pending = []
    const browser = new Browser()
    const source = mode === "different-email" ? "second@example.com" : EMAIL
    await register(browser, FIRST, "Customer", source)
    if (mode === "different-email") await register(new Browser(), SECOND, "Other", EMAIL)

    const token = browser.jar.get("registration-session")!
    if (mode === "modified") {
      const [encoded, signature] = token.split(".")
      const payload = JSON.parse(Buffer.from(encoded, "base64url").toString())
      payload.nonce = "changed"
      browser.jar.set("registration-session", Buffer.from(JSON.stringify(payload)).toString("base64url") + "." + signature)
    }
    if (mode === "expired-cookie" || mode === "expired-record") {
      pending[0].expires_at = Date.now() - 1000
    }
    if (mode === "expired-cookie") {
      const realNow = Date.now
      Date.now = () => realNow() + 31 * 60 * 1000
      try {
        otps[0].expires_at = Date.now() + 60_000
        assert.equal((await verify(browser)).status, 200)
      } finally {
        Date.now = realNow
      }
    } else {
      assert.equal((await verify(browser)).status, 200)
    }
    const user = users.find(u => u.email === EMAIL)!
    assert.equal(user.password_hash, null, mode)
  }
})

test("legacy unverified accounts do not retain an unbound password", async () => {
  users.push({
    id: nextId++, email: EMAIL, phone: null, name: "Customer",
    password_hash: await bcrypt.hash(FIRST, 4), email_verified: null,
  })
  const browser = new Browser()
  await call(browser, "send-otp", { email: EMAIL })
  assert.equal((await verify(browser)).status, 200)
  assert.equal(users[0].password_hash, null)
})

test("a registration session token cannot be used as a login session", async () => {
  const browser = new Browser()
  await register(browser)
  browser.jar.set("auth-token", browser.jar.get("registration-session")!)
  activeBrowser = browser
  const response: Response = await load("app/api/auth/me/route.ts").GET()
  assert.equal(response.status, 401)

  const token = browser.jar.get("auth-token")!
  assert.equal(JSON.parse(Buffer.from(token.split(".")[0], "base64url").toString()).userId, undefined)
})

test("verification codes can only be completed once", async () => {
  const browser = new Browser()
  await register(browser)
  const code = sentCodes.get(EMAIL)!
  assert.equal((await verify(browser, EMAIL, code)).status, 200)
  const other = new Browser()
  assert.equal((await verify(other, EMAIL, code)).status, 400)
  assert.equal(other.sessionWrites().length, 0)
  assert.equal(await matches(FIRST), true)
})

test("password reset by email replaces pending registration details", async () => {
  const browser = new Browser()
  await register(browser, FIRST)
  const token = "dummy-reset-token"
  users[0].reset_token = crypto.createHash("sha256").update(token).digest("hex")
  users[0].reset_token_expiry = Date.now() + 60_000

  const reset = await call(new Browser(), "reset-password", { token, password: SECOND })
  assert.equal(reset.status, 200)
  assert.ok(users[0].email_verified)
  assert.equal(pending.length, 0)

  assert.equal((await verify(browser)).status, 200)
  assert.equal(await matches(SECOND), true)
})

test("registration and verification stop when the required storage is missing", async () => {
  const browser = new Browser()
  await register(browser)
  migrationApplied = false

  const other = new Browser()
  assert.equal((await register(other, SECOND, "Other", "new@example.com")).status, 500)
  assert.equal((await register(other, SECOND)).status, 500)
  assert.equal(users.length, 1)
  assert.equal(other.writes.length, 0)

  assert.equal((await verify(browser)).status, 500)
  assert.equal(users[0].email_verified, null)
  assert.equal(browser.sessionWrites().length, 0)
})

test("registration and verification stop when signing configuration is missing", async () => {
  const browser = new Browser()
  await register(browser)
  delete process.env.JWT_SECRET

  assert.equal((await register(new Browser(), SECOND, "Other", "new@example.com")).status, 500)
  assert.equal((await verify(browser)).status, 500)
  assert.equal(users.length, 1)
  assert.equal(users[0].email_verified, null)
  assert.equal(browser.sessionWrites().length, 0)
})

test("phone-only and non-email sign-up requests are rejected without creating an account or session", async () => {
  const bodies: Record<string, unknown>[] = [
    { identifier: "9000000000" },
    { phone: "9000000000" },
    { identifier: "+91 9000000000" },
    { identifier: "9000000000", email: EMAIL },
    { identifier: "not-an-email" },
    { identifier: "customer@" },
    { identifier: "@example.com" },
    { identifier: "customer@example" },
    { identifier: "customer@@example.com" },
    { identifier: "customer name@example.com" },
    { identifier: "   " },
    { identifier: 9000000000 },
    { identifier: { email: EMAIL } },
    {},
  ];

  for (const body of bodies) {
    const browser = new Browser();
    const result = await call(browser, "register", { name: "Customer", password: FIRST, ...body });
    assert.equal(result.status, 400, JSON.stringify(body));
    assert.deepEqual(result.data, { error: "Please sign up with your email address." });
    assert.equal(users.length, 0);
    assert.equal(pending.length, 0);
    assert.equal(otps.length, 0);
    assert.equal(browser.writes.length, 0);
    assert.equal(result.setCookie, null);
  }
});

test("email registration ignores an optional phone number", async () => {
  const browser = new Browser();
  const result = await call(browser, "register", {
    name: "Customer",
    identifier: EMAIL,
    password: FIRST,
    phone: "9000000000",
  });
  assert.equal(result.status, 200);
  assert.equal(users.length, 1);
  assert.equal(users[0].phone, null);
  assert.equal(browser.sessionWrites().length, 0);

  assert.equal((await verify(browser)).status, 200);
  assert.equal(users[0].phone, null);
  assert.equal(await matches(FIRST), true);

  const byPhone = await call(new Browser(), "login", { identifier: "9000000000", password: FIRST });
  assert.equal(byPhone.status, 401);
  const byEmail = await call(new Browser(), "login", { identifier: EMAIL, password: FIRST });
  assert.equal(byEmail.status, 200);
});

test("existing phone-only accounts can still sign in with their password", async () => {
  users.push({
    id: nextId++, email: null, phone: "9000000000", name: "Customer",
    password_hash: await bcrypt.hash(FIRST, 4), email_verified: new Date(),
  });
  const browser = new Browser();
  const result = await call(browser, "login", { identifier: "9000000000", password: FIRST });
  assert.equal(result.status, 200);
  assert.equal(result.data.user.id, users[0].id);
  assert.equal(browser.sessionWrites().length, 1);
});

test("other sign-in routes do not create phone-only accounts", async () => {
  const browser = new Browser();
  const google = await call(browser, "google", { phone: "9000000000", email: EMAIL });
  assert.equal(google.status, 503);

  const sent = await call(browser, "send-otp", { email: "9000000000" });
  assert.equal(sent.status, 400);

  const verified = await call(browser, "verify-otp", { email: "9000000000", otp: "123456" });
  assert.equal(verified.status, 400);

  assert.equal(users.length, 0);
  assert.equal(browser.writes.length, 0);
});

test("sign-up form uses email only and existing sign-in keeps its phone option", () => {
  assert.equal(PHONE_SIGNUP_ENABLED, false);
  const config = fs.readFileSync(path.join(root, "lib/config/signup.ts"), "utf8");
  assert.match(config, /export const PHONE_SIGNUP_ENABLED(?:\s*:\s*boolean)?\s*=\s*false/);
  assert.doesNotMatch(config, /process\.env/);

  const modal = fs.readFileSync(path.join(root, "components/auth/login-modal.tsx"), "utf8");
  const signup = modal.slice(modal.indexOf('<form onSubmit={handleRegister}'), modal.indexOf('id="register-password"'));
  assert.match(signup, /PHONE_SIGNUP_ENABLED \? "Email or phone" : "Email address"/);
  assert.match(signup, /type=\{PHONE_SIGNUP_ENABLED \? "text" : "email"\}/);
  assert.match(signup, /Sign up with your email/);

  const signin = modal.slice(modal.indexOf('<form onSubmit={handlePasswordLogin}'), modal.indexOf('id="register-name"'));
  assert.match(signin, /Email or phone/);
});
