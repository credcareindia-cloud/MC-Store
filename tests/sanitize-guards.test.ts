import test from "node:test"
import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { spawnSync } from "node:child_process"
import { fileURLToPath } from "node:url"
import {
  assertOutsideGitWorktree,
  assertSameDatabase,
  checkPrivileges,
  parseConnection,
  type Queryable,
} from "../scripts/oneoff/sanitize-guards.ts"

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const script = path.join(repo, "scripts/oneoff/sanitize-cart-wishlist.ts")

test("remote database connections require verified TLS", () => {
  for (const mode of ["verify-full", "require"]) {
    const target = parseConnection("postgresql://user:dummy@ep-example-123.eu-central-1.aws.neon.tech/store?sslmode=" + mode)
    const ssl = target.config.ssl
    assert.ok(ssl && typeof ssl === "object")
    assert.equal(ssl.rejectUnauthorized, true)
    assert.ok(Array.isArray(ssl.ca) && ssl.ca.length > 0)
    assert.equal(target.config.connectionString, undefined)
    assert.equal(target.endpoint, "ep-example-123")
  }
  for (const url of [
    "postgresql://user@localhost/store",
    "postgresql://user@127.0.0.1/store",
    "postgresql://user@[::1]/store",
    "postgresql://user@%2Ftmp%2Fsocket/store",
  ]) {
    assert.equal(parseConnection(url).config.ssl, false)
  }
  assert.equal(
    parseConnection("postgresql://user@ep-example-123-pooler.eu-central-1.aws.neon.tech/store?sslmode=verify-full").endpoint,
    "ep-example-123"
  )
})

test("unsafe database URLs are rejected without printing the URL", () => {
  const remote = "postgresql://user:dummy-secret@db.example.com/store"
  const unsafe = [
    remote,
    ...["disable", "allow", "prefer", "no-verify", "verify-ca"].map((m) => remote + "?sslmode=" + m),
    remote + "?sslmode=verify-full&rejectUnauthorized=false",
    remote + "?sslmode=require&reject_unauthorized=false",
    remote + "?sslmode=verify-full&host=localhost",
    remote + "?sslmode=verify-full&hostaddr=192.0.2.1",
    "postgresql://user:dummy-secret@localhost/store?host=%2Ftmp%2Fsocket",
    remote + "?sslmode=verify-full&sslmode=disable",
    remote + "?ssl=false",
  ]
  for (const url of unsafe) {
    assert.throws(() => parseConnection(url), (e: Error) => {
      assert.equal(e.message.includes("dummy-secret"), false)
      return true
    })
  }
  const r = spawnSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", script], {
    encoding: "utf8",
    env: { ...process.env, DATABASE_URL: remote + "?sslmode=disable" },
  })
  assert.notEqual(r.status, 0)
  const output = r.stdout + r.stderr
  assert.match(output, /DATABASE_URL rejected/)
  assert.equal(output.includes("dummy-secret"), false)
  assert.equal(output.includes("db.example.com"), false)
})

test("cleanup output is refused inside any Git worktree", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-guard-"))
  try {
    const outside = path.join(dir, "outside")
    const worktree = path.join(dir, "worktree")
    const other = path.join(dir, "other")
    fs.mkdirSync(outside)
    fs.mkdirSync(path.join(worktree, ".git"), { recursive: true })
    fs.mkdirSync(other)
    fs.writeFileSync(path.join(other, ".git"), "gitdir: ../elsewhere\n")
    fs.symlinkSync(worktree, path.join(dir, "link"))

    assert.doesNotThrow(() => assertOutsideGitWorktree(outside))
    assert.throws(() => assertOutsideGitWorktree(worktree), /Git worktree/)
    assert.throws(() => assertOutsideGitWorktree(path.join(worktree, "new", "nested")), /Git worktree/)
    assert.throws(() => assertOutsideGitWorktree(other), /Git worktree/)
    assert.throws(() => assertOutsideGitWorktree(path.join(dir, "link", "new")), /Git worktree/)
    assert.throws(() => assertOutsideGitWorktree(repo), /Git worktree/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

function privilegeRow(table: string, column: string, priv: string, extra: Record<string, unknown> = {}) {
  return {
    nspname: "public",
    relname: table,
    column_name: column,
    scope: column ? "column" : "table",
    priv,
    grantable: false,
    is_public: false,
    ...extra,
  }
}

function mockPrivileges(options: {
  user?: string
  superuser?: boolean
  memberships?: string[]
  extra?: Record<string, unknown>[]
  noUpdate?: boolean
} = {}): Queryable {
  const user = options.user ?? "mc_cart_wishlist_normalize"
  return {
    async query(text: string) {
      if (text.includes("FROM pg_roles r WHERE r.rolname = current_user")) {
        return { rows: [{
          current_user: user, session_user: user, oid: "10",
          rolsuper: Boolean(options.superuser), rolcreaterole: false,
          rolcreatedb: false, rolreplication: false, rolbypassrls: false,
        }] }
      }
      if (text.includes("member_roles")) return { rows: (options.memberships ?? []).map((rolname) => ({ rolname })) }
      if (text.includes("owns_database")) return { rows: [{ owns_database: false, can_create: false, can_temp: false, owned_schemas: 0 }] }
      if (text.includes("has_schema_privilege")) return { rows: [] }
      if (text.includes("server_version_num")) return { rows: [{ v: 170000 }] }
      if (text.includes("WITH rel AS")) {
        const rows = [
          privilegeRow("carts", "id", "SELECT"),
          privilegeRow("carts", "cart_data", "SELECT"),
          privilegeRow("wishlists", "id", "SELECT"),
          privilegeRow("wishlists", "product_data", "SELECT"),
        ]
        if (!options.noUpdate) {
          rows.push(privilegeRow("carts", "cart_data", "UPDATE"), privilegeRow("wishlists", "product_data", "UPDATE"))
        }
        return { rows: [...rows, ...(options.extra ?? [])] }
      }
      if (text.includes("to_regclass")) return { rows: [{ present: true }] }
      return { rows: [] }
    },
  }
}

test("privilege check accepts only the restricted role and expected access", async () => {
  const quiet = () => {}
  const role = "mc_cart_wishlist_normalize"
  assert.equal((await checkPrivileges(mockPrivileges(), role, true, quiet)).ok, true)
  assert.equal((await checkPrivileges(mockPrivileges({ user: "other_user" }), role, false, quiet)).ok, false)
  assert.equal((await checkPrivileges(mockPrivileges({ user: "other_user" }), "other_user", false, quiet)).ok, true)
  assert.equal((await checkPrivileges(mockPrivileges({ superuser: true }), role, false, quiet)).ok, false)
  assert.equal((await checkPrivileges(mockPrivileges({ memberships: ["neon_superuser"] }), role, false, quiet)).ok, false)

  const extra = await checkPrivileges(
    mockPrivileges({ extra: [privilegeRow("carts", "user_id", "SELECT")] }), role, false, quiet
  )
  assert.equal(extra.ok, false)

  const pub = await checkPrivileges(
    mockPrivileges({ extra: [
      privilegeRow("wishlists", "", "DELETE"),
      privilegeRow("wishlists", "", "DELETE", { scope: "acl", is_public: true }),
    ] }), role, false, quiet
  )
  assert.equal(pub.ok, false)
  assert.ok(pub.lines.some((l) => l.includes("PUBLIC grant")))

  assert.equal((await checkPrivileges(mockPrivileges({ noUpdate: true }), role, false, quiet)).ok, true)
  assert.equal((await checkPrivileges(mockPrivileges({ noUpdate: true }), role, true, quiet)).ok, false)
})

test("CLI exits nonzero when a required table is missing", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cleanup-missing-"))
  try {
    const preload = path.join(dir, "preload.cjs")
    fs.writeFileSync(preload, [
      "const { createRequire } = require('node:module');",
      "const req = createRequire(" + JSON.stringify(path.join(repo, "package.json")) + ");",
      "const pg = req('pg');",
      "pg.Client.prototype.connect = async function () {};",
      "pg.Client.prototype.end = async function () {};",
      "pg.Client.prototype.query = async function (text, values) {",
      " if (text.includes('FROM pg_roles r WHERE r.rolname = current_user')) return { rows: [{ current_user: 'mc_cart_wishlist_normalize', session_user: 'mc_cart_wishlist_normalize', oid: '10' }] };",
      " if (text.includes('owns_database')) return { rows: [{ owned_schemas: 0 }] };",
      " if (text.includes('server_version_num')) return { rows: [{ v: 170000 }] };",
      " if (text.includes('WITH rel AS')) return { rows: [",
      "   ...[['carts','cart_data'],['wishlists','product_data']].flatMap(([t,c]) =>",
      "     [['id','SELECT'],[c,'SELECT'],[c,'UPDATE']].map(([column,priv]) =>",
      "       ({ nspname:'public', relname:t, column_name:column, scope:'column', priv:priv })))",
      " ] };",
      " if (text.startsWith('SELECT current_database()')) return { rows: [{ name: 'store', branch: null }] };",
      " if (text.includes('to_regclass')) return { rows: [{ present: values[0] !== 'carts' }] };",
      " return { rows: [] };",
      "};",
    ].join("\n"))
    const r = spawnSync(process.execPath, [
      "--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "--require", preload, script,
    ], {
      encoding: "utf8",
      env: { ...process.env, DATABASE_URL: "postgresql://mc_cart_wishlist_normalize@127.0.0.1/store" },
    })
    assert.equal(r.status, 1, r.stdout + r.stderr)
    assert.match(r.stderr, /Required table carts is missing/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test("rollback identity must match endpoint and database name", () => {
  const a = parseConnection("postgresql://user@ep-first-123.eu-central-1.aws.neon.tech/store?sslmode=verify-full")
  const b = parseConnection("postgresql://user@ep-second-456.eu-central-1.aws.neon.tech/store?sslmode=verify-full")
  const saved = { endpoint: a.endpoint, database: "store" }
  assert.doesNotThrow(() => assertSameDatabase(saved, { endpoint: a.endpoint, database: "store" }, "Backup"))
  assert.throws(() => assertSameDatabase(saved, { endpoint: b.endpoint, database: "store" }, "Backup"), /does not match/)
  assert.throws(() => assertSameDatabase(saved, { endpoint: a.endpoint, database: "other" }, "Backup"), /does not match/)
  assert.throws(() => assertSameDatabase({ database: "store" }, { endpoint: a.endpoint, database: "store" }, "Backup"), /does not match/)
  assert.throws(
    () => assertSameDatabase({ ...saved, neon_branch: "br-a" }, { ...saved, neon_branch: "br-b" }, "Backup"),
    /does not match/
  )
})
