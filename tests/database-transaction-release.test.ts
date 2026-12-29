import { register } from "node:module"
register("../tests/helpers/transaction-pg-loader.mjs", import.meta.url)

import test from "node:test"
import assert from "node:assert/strict"

test("database transactions destroy the client only when rollback fails", async () => {
  const previous = process.env.DATABASE_URL
  process.env.DATABASE_URL = "postgresql://localhost:5432/test_only"
  try {
    const pg: any = await import("./mocks/transaction-pg.mock.mjs")
    const { withTransaction } = await import("../lib/db.ts")
    const state = pg.state

    assert.equal(await withTransaction(async () => "ok"), "ok")
    assert.deepEqual(state.statements, ["BEGIN", "COMMIT"])
    assert.deepEqual(state.releases, [[]])

    state.statements.length = 0
    state.releases.length = 0
    const failure = new Error("work failed")
    await assert.rejects(withTransaction(async () => { throw failure }), (e) => e === failure)
    assert.deepEqual(state.statements, ["BEGIN", "ROLLBACK"])
    assert.deepEqual(state.releases, [[]])

    state.statements.length = 0
    state.releases.length = 0
    const rollbackError = new Error("connection lost")
    state.rollbackError = rollbackError
    await assert.rejects(withTransaction(async () => { throw failure }), (e) => e === failure)
    assert.deepEqual(state.statements, ["BEGIN", "ROLLBACK"])
    assert.deepEqual(state.releases, [[rollbackError]])
  } finally {
    if (previous === undefined) delete process.env.DATABASE_URL
    else delete process.env.DATABASE_URL
  }
})
