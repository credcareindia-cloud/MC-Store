
import { pathToFileURL } from "node:url"
import path from "node:path"

export async function resolve(specifier, context, nextResolve) {
  if (specifier === "pg") {
    return { url: pathToFileURL(path.resolve("tests/mocks/transaction-pg.mock.mjs")).href, shortCircuit: true }
  }
  return nextResolve(specifier, context)
}
