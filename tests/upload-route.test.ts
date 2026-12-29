process.env.JWT_SECRET = "Kq7vR2mN9xP4sT8wY3cB6dF1hJ5lA0uE"
process.env.BLOB_READ_WRITE_TOKEN = "dummy-blob-token"

import test, { before, beforeEach, mock } from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import { createRequire } from "node:module"
import ts from "typescript"
import sharp from "sharp"
import { SignJWT } from "jose"
import * as privilegedSession from "../lib/auth/privileged-session.ts"

const root = path.resolve(import.meta.dirname, "..")
const nativeRequire = createRequire(path.join(root, "package.json"))
const secret = process.env.JWT_SECRET!
const MAX = 5 * 1024 * 1024

type Stored = { pathname: string; body: Buffer; options: Record<string, any> }
let stored: Stored[] = []
let deleted: unknown[] = []
let failStorage = false

const image = {} as Record<"jpeg" | "png" | "webp" | "gif", Buffer>

before(async () => {
  for (const format of ["jpeg", "png", "webp", "gif"] as const) {
    image[format] = await sharp({ create: { width: 8, height: 8, channels: 3, background: "#cc2200" } })
      .toFormat(format)
      .toBuffer()
  }
})

function loadModule(file: string): Record<string, any> {
  const filename = path.join(root, file)
  const compiled = ts.transpileModule(fs.readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  }).outputText
  const localRequire = (id: string) => {
    if (id === "next/server") return nativeRequire("next/server")
    if (id === "node:crypto" || id === "node:net") return nativeRequire(id)
    if (id === "sharp") return sharp
    if (id === "@/lib/auth/privileged-session") return privilegedSession
    if (id === "@/lib/upload-rate-limit") return loadModule("lib/upload-rate-limit.ts")
    if (id === "@vercel/blob") {
      return {
        put: async (pathname: string, body: Buffer, options: Record<string, any>) => {
          if (failStorage) throw new Error("internal storage details")
          stored.push({ pathname, body: Buffer.from(body), options })
          return { url: "https://storage.example.com/" + pathname }
        },
        del: async (url: unknown) => { deleted.push(url) },
      }
    }
    throw new Error("Unexpected module: " + id)
  }
  const mod: { exports: Record<string, any> } = { exports: {} }
  new Function("require", "module", "exports", compiled)(localRequire, mod, mod.exports)
  return mod.exports
}

let route: Record<string, any>
const { NextRequest } = nativeRequire("next/server")
const { autoImplementMethods } = nativeRequire("next/dist/server/route-modules/app-route/helpers/auto-implement-methods.js")

async function sign(options: { userId?: number; key?: string; expired?: boolean; noExp?: boolean } = {}) {
  const jwt = new SignJWT({ userId: options.userId ?? 11, email: "synthetic@example.com" })
    .setProtectedHeader({ alg: "HS256" })
  if (!options.noExp) {
    jwt.setExpirationTime(options.expired ? Math.floor(Date.now() / 1000) - 60 : "1h")
  }
  return jwt.sign(new TextEncoder().encode(options.key ?? secret))
}

type Options = {
  token?: string | null
  type?: string | null
  query?: string
  ip?: string
  headers?: Record<string, string>
  stream?: boolean
}

async function post(body: Buffer = image.png, options: Options = {}): Promise<Response> {
  const token = options.token === undefined ? await sign() : options.token
  const headers: Record<string, string> = {
    "x-vercel-forwarded-for": options.ip ?? "192.0.2.10",
    ...options.headers,
  }
  if (options.type !== null) headers["content-type"] = options.type ?? "image/png"
  if (token) headers.cookie = "auth-token=" + token

  let payload: any = new Uint8Array(body)
  if (options.stream) {
    const slice = 1024 * 1024
    let offset = 0
    payload = new ReadableStream({
      pull(controller) {
        if (offset >= body.length) {
          controller.close()
          return
        }
        controller.enqueue(new Uint8Array(body.subarray(offset, offset + slice)))
        offset += slice
      },
    })
  }
  const request = new NextRequest("https://example.com/api/upload" + (options.query ?? ""), {
    method: "POST",
    headers,
    body: payload,
    duplex: "half",
  })
  return route.POST(request)
}

beforeEach(() => {
  process.env.JWT_SECRET = secret
  process.env.BLOB_READ_WRITE_TOKEN = "dummy-blob-token"
  stored = []
  deleted = []
  failStorage = false
  route = loadModule("app/api/upload/route.ts")
})

test("POST upload without a session returns 401", async () => {
  const response = await post(image.png, { token: null })
  assert.equal(response.status, 401)
  assert.deepEqual(await response.json(), { error: "Not authenticated" })
  assert.equal(stored.length, 0)
})

test("POST upload with an invalid or expired session returns 401", async () => {
  const candidates = [
    "invalid-token",
    "%E0%A4%A",
    await sign({ key: "Zx8cV7bN6mQ5wE4rT3yU2iO1pL9kJ8hG" }),
    await sign({ expired: true }),
    await sign({ noExp: true }),
  ]
  for (const token of candidates) {
    const response = await post(image.png, { token })
    assert.equal(response.status, 401)
  }
  const token = await sign()
  delete process.env.JWT_SECRET
  assert.equal((await post(image.png, { token })).status, 401)
  assert.equal(stored.length, 0)
})

test("POST upload accepts supported image types", async () => {
  const cases = [
    ["jpeg", "jpg"],
    ["png", "png"],
    ["webp", "webp"],
    ["gif", "gif"],
  ] as const
  for (const [format, extension] of cases) {
    const response = await post(image[format], { type: "image/" + format })
    assert.equal(response.status, 200, format)
    const saved = stored[stored.length - 1]
    assert.ok(saved.pathname.endsWith("." + extension))
    assert.equal(saved.options.contentType, "image/" + format)
    assert.equal(saved.options.access, "public")
    assert.equal(saved.options.allowOverwrite, false)
    assert.deepEqual(saved.body, image[format])
    assert.deepEqual(await response.json(), { url: "https://storage.example.com/" + saved.pathname })
    assert.equal(response.headers.get("cache-control"), "no-store")
  }
})

test("POST upload rejects non-image and mismatched file types", async () => {
  const cases: [Buffer, string | null][] = [
    [Buffer.from("%PDF-1.7 synthetic"), "application/pdf"],
    [Buffer.from("<svg xmlns='http://www.w3.org/2000/svg'></svg>"), "image/svg+xml"],
    [Buffer.from("<html>synthetic</html>"), "image/png"],
    [Buffer.from("<html>synthetic</html>"), "text/html"],
    [image.png, "image/jpeg"],
    [image.jpeg, "text/plain"],
    [image.png, null],
    [image.png.subarray(0, 12), "image/png"],
  ]
  for (const [body, type] of cases) {
    const response = await post(body, { type, query: "?filename=photo.png" })
    assert.equal(response.status, 415)
  }
  assert.equal(stored.length, 0)
})

test("POST upload rejects files above 5MB", async () => {
  const oversize = Buffer.alloc(MAX + 1)
  image.png.copy(oversize)
  assert.equal((await post(oversize)).status, 413)
  assert.equal((await post(oversize, { stream: true })).status, 413)
  assert.equal((await post(image.png, { headers: { "content-length": String(MAX + 1) } })).status, 413)
  assert.equal(stored.length, 0)
})

test("POST upload rejects an empty file", async () => {
  assert.equal((await post(Buffer.alloc(0))).status, 400)
  assert.equal(stored.length, 0)
})

test("POST upload uses a server-generated name for each user", async () => {
  for (const query of [
    "?filename=../../products/photo.html",
    "?filename=photo.png&path=shared",
    "",
  ]) {
    const response = await post(image.png, { query })
    assert.equal(response.status, 200)
  }
  const other = await post(image.jpeg, {
    type: "image/jpeg",
    token: await sign({ userId: 22 }),
    query: "?filename=uploads/11/photo.png",
  })
  assert.equal(other.status, 200)

  for (const saved of stored.slice(0, 3)) {
    assert.match(saved.pathname, /^uploads\/11\/[0-9a-f-]{36}\.png$/)
  }
  assert.match(stored[3].pathname, /^uploads\/22\/[0-9a-f-]{36}\.jpg$/)
  assert.equal(new Set(stored.map((saved) => saved.pathname)).size, 4)
})

test("POST upload compresses larger images and names the stored format", async () => {
  const width = 900
  const height = 900
  const pixels = crypto.randomBytes(width * height * 3)
  const large = await sharp(pixels, { raw: { width, height, channels: 3 } }).png({ compressionLevel: 0 }).toBuffer()
  assert.ok(large.length > 1024 * 1024 && large.length <= MAX)
  const response = await post(large)
  assert.equal(response.status, 200)
  assert.equal(stored.length, 1)
  assert.ok(stored[0].body.length < large.length)
  assert.match(stored[0].pathname, /^uploads\/11\/[0-9a-f-]{36}\.webp$/)
  assert.equal(stored[0].options.contentType, "image/webp")
  assert.equal((await sharp(stored[0].body).metadata()).format, "webp")
})

test("POST upload returns 429 after the per-user limit and resets later", async () => {
  let now = Date.now()
  const clock = mock.method(Date, "now", () => now)
  try {
    for (let i = 0; i < 20; i++) {
      const response = await post(image.png, { ip: "192.0.2." + (i + 1) })
      assert.equal(response.status, 200)
    }
    const limited = await post(image.png, { ip: "198.51.100.1" })
    assert.equal(limited.status, 429)
    assert.ok(Number(limited.headers.get("retry-after")) > 0)
    assert.equal(stored.length, 20)

    assert.equal((await post(image.png, { token: await sign({ userId: 22 }) })).status, 200)

    now += 10 * 60 * 1000
    assert.equal((await post(image.png)).status, 200)
  } finally {
    clock.mock.restore()
  }
})

test("POST upload returns 429 after the per-IP limit", async () => {
  for (let i = 0; i < 60; i++) {
    const response = await post(image.png, { token: await sign({ userId: 100 + i }) })
    assert.equal(response.status, 200)
  }
  const limited = await post(image.png, { token: await sign({ userId: 999 }) })
  assert.equal(limited.status, 429)
  assert.equal(stored.length, 60)
  assert.equal(
    (await post(image.png, { token: await sign({ userId: 999 }), ip: "198.51.100.2" })).status,
    200,
  )
})

test("POST upload returns a generic error when storage is unavailable", async () => {
  const log = mock.method(console, "error", () => undefined)
  try {
    failStorage = true
    const response = await post()
    assert.equal(response.status, 500)
    assert.deepEqual(await response.json(), { error: "Failed to upload file" })

    delete process.env.BLOB_READ_WRITE_TOKEN
    const missing = await post()
    assert.equal(missing.status, 500)
    assert.deepEqual(await missing.json(), { error: "Image upload unavailable" })
    assert.equal(stored.length, 0)
  } finally {
    log.mock.restore()
  }
})

test("DELETE upload is not available", async () => {
  assert.equal(route.DELETE, undefined)
  const handlers = autoImplementMethods(route)
  const response = await handlers.DELETE()
  assert.equal(response.status, 405)
  assert.equal(deleted.length, 0)
})
