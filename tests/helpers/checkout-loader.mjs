// Test-only hooks for checkout pricing tests: resolve "@/..." aliases and
// extensionless imports, and replace data access and email with in-memory stand-ins.
import { pathToFileURL, fileURLToPath } from "node:url"
import path from "node:path"
import fs from "node:fs"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")
const MOCKS = {
  [path.join(ROOT, "lib/database.ts")]: pathToFileURL(path.join(ROOT, "tests/mocks/checkout-database.mock.ts")).href,
  [path.join(ROOT, "lib/db.ts")]: pathToFileURL(path.join(ROOT, "tests/mocks/checkout-database.mock.ts")).href,
}

function tryFile(p) {
  for (const c of [p, p + ".ts", p + ".tsx", p + ".js", p + ".mjs", path.join(p, "index.ts"), path.join(p, "index.js")]) {
    if (fs.existsSync(c) && fs.statSync(c).isFile()) return c
  }
  return null
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "next/headers") {
    return { url: pathToFileURL(path.join(ROOT, "tests/mocks/checkout-headers.mock.ts")).href, shortCircuit: true }
  }
  if (specifier === "razorpay") {
    return { url: pathToFileURL(path.join(ROOT, "tests/mocks/checkout-razorpay.mock.ts")).href, shortCircuit: true }
  }
  if (specifier === "nodemailer") {
    return { url: pathToFileURL(path.join(ROOT, "tests/mocks/checkout-nodemailer.mock.ts")).href, shortCircuit: true }
  }
  let target = null
  if (specifier.startsWith("@/")) {
    target = tryFile(path.join(ROOT, specifier.slice(2)))
  } else if ((specifier.startsWith("./") || specifier.startsWith("../")) && context.parentURL?.startsWith("file:")) {
    const base = path.resolve(path.dirname(fileURLToPath(context.parentURL)), specifier)
    target = tryFile(base)
  } else if (specifier === "next/server") {
    target = tryFile(path.join(ROOT, "node_modules/next/server"))
  }
  if (target) {
    if (MOCKS[target]) return { url: MOCKS[target], shortCircuit: true }
    return { url: pathToFileURL(target).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
