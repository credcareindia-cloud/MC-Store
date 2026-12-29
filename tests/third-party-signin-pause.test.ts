import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { createRequire } from "node:module"
import ts from "typescript"
import { THIRD_PARTY_SIGNIN_ENABLED } from "../lib/config/third-party-signin.ts"

const root = path.resolve(import.meta.dirname, "..")
const nativeRequire = createRequire(path.join(root, "package.json"))

function loadRoute() {
  const filename = path.join(root, "app/api/auth/google/route.ts")
  const source = fs.readFileSync(filename, "utf8")
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true },
    fileName: filename,
  }).outputText
  const unexpected: string[] = []
  const localRequire = (id: string) => {
    if (id === "next/server") return nativeRequire(id)
    unexpected.push(id)
    throw new Error("Unexpected module: " + id)
  }
  const mod: { exports: Record<string, any> } = { exports: {} }
  new Function("require", "module", "exports", compiled)(localRequire, mod, mod.exports)
  return { handlers: mod.exports, unexpected }
}

function assertUnavailable(response: Response) {
  assert.equal(response.status, 503)
  assert.equal(response.headers.get("set-cookie"), null)
  assert.deepEqual(response.headers.getSetCookie(), [])
  assert.equal(
    response.headers.getSetCookie().some((cookie) => cookie.includes("auth-token")),
    false
  )
}

test("third-party sign-in endpoint returns 503 without issuing a session", async () => {
  const { handlers, unexpected } = loadRoute()
  assert.deepEqual(Object.keys(handlers).sort(), ["POST"])
  const request = new Request("https://example.com/api/auth/google", { method: "POST" })
  const response = await handlers.POST(request)
  assertUnavailable(response)
  assert.deepEqual(await response.json(), { error: "Service temporarily unavailable" })
  assert.deepEqual(unexpected, [])
})

test("third-party sign-in endpoint returns 503 for requests containing sign-in data", async () => {
  const { handlers, unexpected } = loadRoute()
  const bodies = [
    { email: "shopper@example.com", credential: "dummy-credential" },
    { email: "shopper@example.com", token: "dummy-token" },
    { email: "shopper@example.com" },
    { credential: "dummy-credential" },
  ]
  for (const body of bodies) {
    const request = new Request("https://example.com/api/auth/google", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    })
    const response = await handlers.POST(request)
    assertUnavailable(response)
    assert.deepEqual(await response.json(), { error: "Service temporarily unavailable" })
    assert.equal(request.bodyUsed, false)
  }
  const malformed = new Request("https://example.com/api/auth/google", {
    method: "POST",
    body: "not-json",
  })
  assertUnavailable(await handlers.POST(malformed))
  assert.deepEqual(unexpected, [])
})

test("third-party sign-in control and divider are hidden while other sign-in methods remain", () => {
  assert.equal(THIRD_PARTY_SIGNIN_ENABLED, false)
  const config = fs.readFileSync(path.join(root, "lib/config/third-party-signin.ts"), "utf8")
  assert.match(config, /export const THIRD_PARTY_SIGNIN_ENABLED(?:\s*:\s*boolean)?\s*=\s*false/)
  assert.doesNotMatch(config, /process\.env/)

  const modal = fs.readFileSync(path.join(root, "components/auth/login-modal.tsx"), "utf8")
  const sf = ts.createSourceFile("login-modal.tsx", modal, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const gates: ts.JsxExpression[] = []
  const visit = (node: ts.Node) => {
    if (
      ts.isJsxExpression(node) &&
      node.expression &&
      ts.isBinaryExpression(node.expression) &&
      node.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken &&
      node.expression.left.getText(sf) === "THIRD_PARTY_SIGNIN_ENABLED"
    ) {
      gates.push(node)
    }
    ts.forEachChild(node, visit)
  }
  visit(sf)
  assert.equal(gates.length, 1)
  const gated = gates[0].getText(sf)
  assert.match(gated, /onClick=\{handleGoogleSignIn\}/)
  assert.match(gated, /Continue with Google/)
  assert.match(gated, />\s*or\s*</)
  assert.equal(modal.split("<GoogleIcon").length - 1, 1)
  assert.equal(modal.split("onClick={handleGoogleSignIn}").length - 1, 1)

  assert.match(modal, /if \(!THIRD_PARTY_SIGNIN_ENABLED \|\| !isOpen\) return\s+const scriptId = "google-gsi-client"/)
  assert.match(modal, /const handleGoogleSignIn = useCallback\(async \(\) => \{\s+if \(!THIRD_PARTY_SIGNIN_ENABLED\) return/)
  const context = fs.readFileSync(path.join(root, "lib/contexts/auth-context.tsx"), "utf8")
  assert.match(context, /if \(!THIRD_PARTY_SIGNIN_ENABLED\) \{\s+throw new Error\("Service temporarily unavailable"\)\s+\}\s+const response = await fetch\("\/api\/auth\/google"/)

  assert.match(modal, /onSubmit=\{handlePasswordLogin\}/)
  assert.match(modal, /loginWithPassword/)
  assert.match(modal, /sendOTP/)
  assert.match(modal, /registerWithPassword/)
})
