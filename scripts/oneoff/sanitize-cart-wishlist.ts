// One-off normalization of stored cart and wishlist data.
// Default mode is dry-run. Requires Node with built-in TypeScript support.
import fs from "node:fs"
import path from "node:path"
import crypto from "node:crypto"
import { fileURLToPath, pathToFileURL } from "node:url"
import { parseArgs } from "node:util"
import pg from "pg"
import {
  GuardError,
  assertOutsideGitWorktree,
  assertSameDatabase,
  checkPrivileges,
  parseConnection,
  type DatabaseIdentity,
} from "./sanitize-guards.ts"
import { toPublicCartData, toPublicWishlistItem } from "../../lib/serializers/public-product.ts"

export type TableName = "carts" | "wishlists"
const TABLES: TableName[] = ["carts", "wishlists"]
const COLUMN: Record<TableName, string> = { carts: "cart_data", wishlists: "product_data" }
const LOCK_ID = 74190521
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..")

class SafeError extends Error {}

function isObject(v: unknown): v is Record<string, unknown> {
  return v !== null && typeof v === "object" && !Array.isArray(v)
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]"
  if (isObject(v)) {
    return "{" + Object.keys(v).sort().map((k) => JSON.stringify(k) + ":" + canonical(v[k])).join(",") + "}"
  }
  return JSON.stringify(v) ?? "null"
}

function sha(v: string): string {
  return crypto.createHash("sha256").update(v).digest("hex")
}

export type Result =
  | { status: "changed"; next: string }
  | { status: "unchanged" }
  | { status: "failed" }

/** Accepts the database text representation of jsonb, json, or a text column. */
export function sanitizeStored(table: TableName, raw: string | null): Result {
  try {
    if (raw === null) return { status: "failed" }
    let parsed: unknown = JSON.parse(raw)
    let encoded = false
    if (typeof parsed === "string") {
      parsed = JSON.parse(parsed)
      encoded = true
    }
    let next: unknown
    if (table === "carts") {
      const lines = Array.isArray(parsed)
        ? parsed
        : isObject(parsed) && Array.isArray(parsed.items) ? parsed.items : null
      if (!lines || !lines.every((line) => isObject(line) && isObject(line.menuItem))) {
        return { status: "failed" }
      }
      next = toPublicCartData(parsed)
    } else {
      if (!isObject(parsed) || parsed.id === undefined || parsed.id === null || parsed.id === "") {
        return { status: "failed" }
      }
      next = toPublicWishlistItem(parsed)
    }
    if (!encoded && canonical(parsed) === canonical(next)) return { status: "unchanged" }
    return { status: "changed", next: JSON.stringify(next) }
  } catch {
    return { status: "failed" }
  }
}

type Counts = {
  total: number
  would_change: number
  parse_failed: number
  written: number
  concurrent_skipped: number
}

type Cursor = { after: string; done: boolean }
type State = Record<TableName, Cursor>
type BackupRow = {
  type: "row"
  table: TableName
  id: string
  original: string
  sanitized: string
}
type Schema = Partial<Record<TableName, string>>

function emptyCounts(): Counts {
  return { total: 0, would_change: 0, parse_failed: 0, written: 0, concurrent_skipped: 0 }
}

function fail(message: string): never {
  throw new SafeError(message)
}

function integer(value: string | undefined, name: string, fallback: number | undefined, allowZero = false): number {
  if (value === undefined) {
    if (fallback === undefined) return fail("Missing option " + name)
    return fallback
  }
  if (!/^\d+$/.test(value)) return fail("Invalid option " + name)
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < (allowZero ? 0 : 1)) return fail("Invalid option " + name)
  return n
}

function backupDirectory(dir: string): string {
  const abs = path.resolve(dir)
  assertOutsideGitWorktree(abs)
  fs.mkdirSync(abs, { recursive: true, mode: 0o700 })
  const real = fs.realpathSync(abs)
  assertOutsideGitWorktree(real)
  const st = fs.statSync(real)
  if (!st.isDirectory() || (st.mode & 0o077) !== 0) fail("Backup directory must be private (chmod 700).")
  return real
}

async function inspectSchema(client: pg.Client, tables: TableName[]): Promise<Schema> {
  const schema: Schema = {}
  for (const table of tables) {
    const exists = await client.query("SELECT to_regclass($1) IS NOT NULL AS present", [table])
    if (!exists.rows[0].present) {
      console.log(table + " table_missing=1")
      fail("Required table " + table + " is missing.")
    }
    const cols = await client.query(
      [
        "SELECT a.attname, format_type(a.atttypid, a.atttypmod) AS type",
        "FROM pg_attribute a",
        "WHERE a.attrelid = to_regclass($1) AND a.attnum > 0 AND NOT a.attisdropped",
      ].join(" "),
      [table]
    )
    const types = new Map<string, string>(cols.rows.map((r) => [r.attname, r.type]))
    const dataType = types.get(COLUMN[table])
    const idType = types.get("id")
    if (!dataType || !["jsonb", "json", "text", "character varying"].includes(dataType.replace(/\(.*\)$/, ""))) {
      fail("Unsupported data column type in " + table + ".")
    }
    if (!idType || !["integer", "bigint", "smallint"].includes(idType)) {
      fail("Unsupported primary key type in " + table + ".")
    }
    const pk = await client.query(
      [
        "SELECT a.attname FROM pg_index i",
        "JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY(i.indkey)",
        "WHERE i.indrelid = to_regclass($1) AND i.indisprimary",
      ].join(" "),
      [table]
    )
    if (pk.rows.length !== 1 || pk.rows[0].attname !== "id") fail("Expected primary key id in " + table + ".")
    schema[table] = dataType
  }
  return schema
}

function cast(type: string): string {
  if (type === "jsonb") return "$1::jsonb"
  if (type === "json") return "$1::json"
  return "$1::text"
}

function sameStored(a: string | null, b: string | null): boolean {
  if (a === b) return true
  if (a === null || b === null) return false
  try {
    return canonical(JSON.parse(a)) === canonical(JSON.parse(b))
  } catch {
    return false
  }
}

function timestamp(): string {
  return new Date().toISOString().replace(/[:.]/g, "-") + "-" + crypto.randomBytes(4).toString("hex")
}

function writeBackup(dir: string, rows: BackupRow[], schema: Schema, database: string, identity: DatabaseIdentity): { file: string; verified: BackupRow[] } {
  const file = path.join(dir, "cart-wishlist-backup-" + timestamp() + ".jsonl")
  try {
    assertOutsideGitWorktree(dir)
    const lines = [
      JSON.stringify({ type: "header", version: 2, created_at: new Date().toISOString(), database, endpoint: identity.endpoint, neon_branch: identity.neon_branch ?? null, schema }),
      ...rows.map((row) => JSON.stringify(row)),
    ]
    const body = lines.map((l) => l + "\n").join("")
    const footer = JSON.stringify({ type: "footer", count: rows.length, sha256: sha(body) }) + "\n"
    const fd = fs.openSync(file, "wx", 0o600)
    try {
      fs.writeFileSync(fd, body + footer)
      fs.fsyncSync(fd)
    } finally {
      fs.closeSync(fd)
    }
    const dfd = fs.openSync(dir, "r")
    try { fs.fsyncSync(dfd) } finally { fs.closeSync(dfd) }
    const verified = readBackup(file)
    assertSameDatabase(verified.identity, identity, 'Backup')
    if (verified.rows.length !== rows.length || verified.database !== database) throw new Error("verify")
    return { file, verified: verified.rows }
  } catch {
    return fail("Backup failed; no database changes were made.")
  }
}

export function readBackup(file: string): { rows: BackupRow[]; database: string; identity: DatabaseIdentity } {
  let lines: string[]
  try {
    lines = fs.readFileSync(file, "utf8").split("\n")
  } catch {
    return fail("Cannot read backup file.")
  }
  if (lines[lines.length - 1] === "") lines.pop()
  try {
    const header = JSON.parse(lines[0])
    const footer = JSON.parse(lines[lines.length - 1])
    if (header.type !== "header" || header.version !== 2 || typeof header.endpoint !== "string" || !header.endpoint || footer.type !== "footer") throw new Error("format")
    const body = lines.slice(0, -1)
    const calculated = sha(body.map((l) => l + "\n").join(""))
    if (calculated !== footer.sha256 || footer.count !== body.length - 1) throw new Error("checksum")
    const seen = new Set<string>()
    const rows: BackupRow[] = body.slice(1).map((line) => {
      const r = JSON.parse(line)
      if (
        r.type !== "row" || !TABLES.includes(r.table) || typeof r.id !== "string" || !/^-?\d+$/.test(r.id) ||
        typeof r.original !== "string" || typeof r.sanitized !== "string"
      ) throw new Error("row")
      const key = r.table + ":" + r.id
      if (seen.has(key)) throw new Error("duplicate")
      seen.add(key)
      return r as BackupRow
    })
    return { rows, database: String(header.database), identity: { endpoint: header.endpoint, database: String(header.database), neon_branch: header.neon_branch ?? null } }
  } catch {
    return fail("Backup file is incomplete or invalid.")
  }
}

function saveCheckpoint(file: string, state: State, identity: DatabaseIdentity, tables: TableName[]): void {
  assertOutsideGitWorktree(path.dirname(file))
  const tmp = file + "." + process.pid + ".tmp"
  fs.writeFileSync(tmp, JSON.stringify({ version: 2, database: identity.database, endpoint: identity.endpoint, neon_branch: identity.neon_branch ?? null, tables, state }) + "\n", { mode: 0o600 })
  fs.renameSync(tmp, file)
}

const HELP = [
  "Usage: node scripts/oneoff/sanitize-cart-wishlist.ts [options]",
  "",
  "  --dry-run                 Read-only scan (default)",
  "  --apply                   Write changes; also requires CONFIRM_SANITIZE=yes",
  "  --backup-dir <dir>        Private backup directory outside the repository (required for --apply)",
  "  --table <carts|wishlists> Process only one table",
  "  --limit <n>               Scan at most n rows in total (canary)",
  "  --batch-size <n>          Rows per transaction (default 500)",
  "  --carts-after <id>        Start carts after this primary key",
  "  --wishlists-after <id>    Start wishlists after this primary key",
  "  --checkpoint <file>       Save apply progress to this file after each batch",
  "  --resume                  Resume from --checkpoint",
  "  --rollback <file>         Restore from a backup; dry-run unless --apply and CONFIRM_ROLLBACK=yes",
  "  --expected-role <name>    Required database role (default mc_cart_wishlist_normalize)",
  "  --failed-ids <file>       Write only table names and primary keys of unreadable rows to a new private file",
].join("\n")

function printCounts(label: string, counts: Record<string, number>): void {
  console.log(label + " " + Object.entries(counts).map(([k, v]) => k + "=" + v).join(" "))
}

async function runRollback(
  client: pg.Client,
  file: string,
  apply: boolean,
  batchSize: number,
  database: string,
  identity: DatabaseIdentity,
  selected?: TableName,
  limit?: number
): Promise<void> {
  const backup = readBackup(file)
  assertSameDatabase(backup.identity, identity, "Backup")
  let rows = backup.rows.filter((r) => !selected || r.table === selected)
  if (limit !== undefined) rows = rows.slice(0, limit)
  const schema = await inspectSchema(client, [...new Set(rows.map((r) => r.table))])
  const counts = { total: rows.length, would_restore: 0, restored: 0, already_original: 0, changed_since_cleanup: 0, missing: 0 }

  for (let i = 0; i < rows.length; i += batchSize) {
    const batch = rows.slice(i, i + batchSize)
    await client.query(apply ? "BEGIN" : "BEGIN READ ONLY")
    try {
      for (const r of batch) {
        const type = schema[r.table]
        if (!type) {
          counts.missing++
          continue
        }
        const col = COLUMN[r.table]
        const current = await client.query(
          "SELECT " + col + "::text AS value FROM " + r.table + " WHERE id = $1" + (apply ? " FOR UPDATE" : ""),
          [r.id]
        )
        if (current.rows.length === 0) {
          counts.missing++
        } else if (current.rows[0].value === r.original) {
          counts.already_original++
        } else if (sameStored(current.rows[0].value, r.sanitized)) {
          counts.would_restore++
          if (apply) {
            await client.query("UPDATE " + r.table + " SET " + col + " = " + cast(type) + " WHERE id = $2", [r.original, r.id])
            counts.restored++
          }
        } else {
          counts.changed_since_cleanup++
        }
      }
      await client.query("COMMIT")
      console.log("progress rollback processed=" + Math.min(i + batch.length, rows.length) + " total=" + rows.length)
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {})
      throw e
    }
  }
  console.log("mode=" + (apply ? "rollback-apply" : "rollback-dry-run"))
  printCounts("rollback", counts)
}

async function main(): Promise<void> {
  let values: Record<string, string | boolean | undefined>
  try {
    values = parseArgs({
      args: process.argv.slice(2),
      strict: true,
      allowPositionals: false,
      options: {
        "dry-run": { type: "boolean" },
        apply: { type: "boolean" },
        help: { type: "boolean" },
        "backup-dir": { type: "string" },
        table: { type: "string" },
        limit: { type: "string" },
        "batch-size": { type: "string" },
        "carts-after": { type: "string" },
        "wishlists-after": { type: "string" },
        checkpoint: { type: "string" },
        resume: { type: "boolean" },
        rollback: { type: "string" },
        "expected-role": { type: "string" },
        "failed-ids": { type: "string" },
      },
    }).values as Record<string, string | boolean | undefined>
  } catch {
    return fail("Invalid arguments. Use --help for usage.")
  }
  if (values.help) {
    console.log(HELP)
    return
  }
  const str = (k: string): string | undefined => typeof values[k] === "string" ? values[k] as string : undefined
  const apply = values.apply === true
  if (apply && values["dry-run"]) fail("Use either --apply or --dry-run.")
  const rollback = str("rollback")
  if (apply) {
    const expected = rollback ? "CONFIRM_ROLLBACK" : "CONFIRM_SANITIZE"
    if (process.env[expected] !== "yes") fail("Write refused: set " + expected + "=yes together with --apply.")
  }
  const expectedRole = str("expected-role") ?? "mc_cart_wishlist_normalize"
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,62}$/.test(expectedRole)) fail("Invalid option --expected-role.")
  const batchSize = integer(str("batch-size"), "--batch-size", 500)
  const limit = str("limit") === undefined ? undefined : integer(str("limit"), "--limit", undefined)
  const selectedRaw = str("table")
  if (selectedRaw !== undefined && !TABLES.includes(selectedRaw as TableName)) fail("Invalid option --table.")
  const selected = selectedRaw as TableName | undefined
  const tables = selected ? [selected] : TABLES

  let state: State = {
    carts: { after: String(integer(str("carts-after"), "--carts-after", 0, true)), done: false },
    wishlists: { after: String(integer(str("wishlists-after"), "--wishlists-after", 0, true)), done: false },
  }
  const checkpoint = str("checkpoint") ? path.resolve(str("checkpoint")!) : undefined
  let saved: (Partial<DatabaseIdentity> & { tables?: TableName[]; state?: State }) | undefined
  if (checkpoint) assertOutsideGitWorktree(path.dirname(checkpoint))
  const failedIds = str("failed-ids") ? path.resolve(str("failed-ids")!) : undefined
  if (failedIds) {
    if (rollback) fail("--failed-ids cannot be combined with --rollback.")
    assertOutsideGitWorktree(path.dirname(failedIds))
    if (fs.existsSync(failedIds)) fail("The --failed-ids file already exists. Choose a new file.")
  }
  if (values.resume) {
    if (!checkpoint || !fs.existsSync(checkpoint)) fail("--resume requires an existing --checkpoint file.")
    if (str("carts-after") !== undefined || str("wishlists-after") !== undefined) fail("Do not combine --resume with manual cursors.")
    try {
      saved = JSON.parse(fs.readFileSync(checkpoint!, "utf8"))
    } catch {
      fail("Cannot read checkpoint file.")
    }
  }
  let backupDir: string | undefined
  if (apply && !rollback) {
    const dir = str("backup-dir")
    if (!dir) fail("Write refused: --apply requires --backup-dir.")
    try {
      backupDir = backupDirectory(dir!)
    } catch (e) {
      if (e instanceof SafeError || e instanceof GuardError) throw e
      fail("Backup directory could not be prepared; no database changes were made.")
    }
  }

  const url = process.env.DATABASE_URL
  if (!url) fail("DATABASE_URL is required.")
  const target = parseConnection(url!)
  const client = new pg.Client(target.config)
  client.on("error", () => {})
  await client.connect()
  try {
    await client.query("SET lock_timeout = '5s'")
    await client.query("SET statement_timeout = '60s'")
    await client.query("SET idle_in_transaction_session_timeout = '60s'")
    await client.query("SET search_path = public, pg_catalog")
    const report = await checkPrivileges(client, expectedRole, apply)
    if (!report.ok) fail("Aborted: database role or privileges do not match the required restricted access.")

    const db = await client.query(
      "SELECT current_database() AS name, " +
      "NULLIF(current_setting('neon.branch_id', true), '') AS branch"
    )
    const database = String(db.rows[0].name)
    const identity: DatabaseIdentity = {
      endpoint: target.endpoint,
      database,
      neon_branch: db.rows[0].branch ?? null,
    }
    if (apply) {
      const lock = await client.query("SELECT pg_try_advisory_lock($1) AS locked", [LOCK_ID])
      if (!lock.rows[0].locked) fail("Another cleanup or rollback run is active.")
    }
    if (rollback) {
      await runRollback(client, rollback, apply, batchSize, database, identity, selected, limit)
      return
    }

    if (saved) {
      assertSameDatabase(saved, identity, "Checkpoint")
      if (saved.database !== database || JSON.stringify(saved.tables) !== JSON.stringify(tables) || !saved.state) {
        fail("Checkpoint does not match this database or table selection.")
      }
      for (const t of TABLES) {
        const c = saved.state![t]
        if (!c || typeof c.done !== "boolean" || typeof c.after !== "string" || !/^\d+$/.test(c.after)) {
          fail("Checkpoint file is invalid.")
        }
      }
      state = saved.state!
    } else if (apply && checkpoint && fs.existsSync(checkpoint)) {
      fail("Checkpoint file already exists. Use --resume or choose a new checkpoint path.")
    }

    const schema = await inspectSchema(client, tables)
    const counts: Record<TableName, Counts> = { carts: emptyCounts(), wishlists: emptyCounts() }
    console.log("mode=" + (apply ? "apply" : "dry-run"))

    let remaining = limit ?? Number.POSITIVE_INFINITY
    const plan: BackupRow[] = []
    const failedRows: { table: TableName; id: string }[] = []
    const scopeEnd: State = structuredClone(state)

    if (!apply) await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY")
    try {
      for (const table of tables) {
        if (!schema[table] || state[table].done) continue
        while (remaining > 0) {
          const size = Math.min(batchSize, remaining)
          const res = await client.query(
            "SELECT id::text AS id, " + COLUMN[table] + "::text AS value FROM " + table +
            " WHERE " + table + ".id > $1 ORDER BY " + table + ".id ASC LIMIT $2",
            [scopeEnd[table].after, size]
          )
          if (res.rows.length === 0) {
            scopeEnd[table].done = true
            break
          }
          for (const row of res.rows) {
            counts[table].total++
            remaining--
            scopeEnd[table].after = row.id
            const result = sanitizeStored(table, row.value)
            if (result.status === "failed") {
              counts[table].parse_failed++
              if (failedIds) failedRows.push({ table, id: row.id })
            }
            else if (result.status === "changed") {
              counts[table].would_change++
              if (apply) plan.push({ type: "row", table, id: row.id, original: row.value, sanitized: result.next })
            }
          }
          console.log("progress scan " + table + " total=" + counts[table].total)
        }
      }
      if (!apply) await client.query("COMMIT")
    } catch (e) {
      if (!apply) await client.query("ROLLBACK").catch(() => {})
      throw e
    }

    if (failedIds) {
      assertOutsideGitWorktree(path.dirname(failedIds))
      fs.writeFileSync(failedIds, failedRows.map((r) => JSON.stringify(r) + "\n").join(""), { flag: "wx", mode: 0o600 })
      console.log("failed_ids exported=" + failedRows.length)
    }

    if (apply) {
      const backup = writeBackup(backupDir!, plan, schema, database, identity)
      console.log("backup_file=" + path.basename(backup.file))
      console.log("backup rows=" + backup.verified.length)
      const byTable: Record<TableName, Map<string, BackupRow>> = { carts: new Map(), wishlists: new Map() }
      for (const row of backup.verified) byTable[row.table].set(row.id, row)

      counts.carts = emptyCounts()
      counts.wishlists = emptyCounts()
      let writeRemaining = limit ?? Number.POSITIVE_INFINITY

      for (const table of tables) {
        const type = schema[table]
        if (!type || state[table].done) continue
        while (writeRemaining > 0) {
          const size = Math.min(batchSize, writeRemaining)
          await client.query("BEGIN")
          try {
            const end = scopeEnd[table]
            const res = await client.query(
              "SELECT id::text AS id, " + COLUMN[table] + "::text AS value FROM " + table +
              " WHERE " + table + ".id > $1 AND " + (end.done ? "TRUE" : "id <= $3") +
              " ORDER BY " + table + ".id ASC LIMIT $2 FOR UPDATE",
              end.done ? [state[table].after, size] : [state[table].after, size, end.after]
            )
            if (res.rows.length === 0) {
              await client.query("COMMIT")
              state[table] = { ...end }
              if (checkpoint) saveCheckpoint(checkpoint, state, identity, tables)
              break
            }
            const next: State = structuredClone(state)
            const delta = emptyCounts()
            for (const row of res.rows) {
              delta.total++
              next[table].after = row.id
              const result = sanitizeStored(table, row.value)
              if (result.status === "failed") {
                delta.parse_failed++
                continue
              }
              if (result.status === "unchanged") continue
              delta.would_change++
              const savedRow = byTable[table].get(row.id)
              if (!savedRow || savedRow.original !== row.value) {
                delta.concurrent_skipped++
                continue
              }
              await client.query(
                "UPDATE " + table + " SET " + COLUMN[table] + " = " + cast(type) + " WHERE id = $2",
                [savedRow.sanitized, row.id]
              )
              delta.written++
            }
            await client.query("COMMIT")
            writeRemaining -= res.rows.length
            state = next
            for (const k of Object.keys(delta) as (keyof Counts)[]) counts[table][k] += delta[k]
            if (checkpoint) saveCheckpoint(checkpoint, state, identity, tables)
            console.log("progress write " + table + " total=" + counts[table].total + " written=" + counts[table].written)
          } catch (e) {
            await client.query("ROLLBACK").catch(() => {})
            throw e
          }
        }
      }
    }

    const total = emptyCounts()
    for (const table of tables) {
      printCounts(table, { ...counts[table] })
      for (const k of Object.keys(total) as (keyof Counts)[]) total[k] += counts[table][k]
    }
    printCounts("all", { ...total })
  } finally {
    await client.end().catch(() => {})
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  main().catch((error: unknown) => {
    if (error instanceof SafeError || error instanceof GuardError) {
      console.error(error.message)
    } else {
      const code = typeof error === "object" && error !== null ? (error as { code?: unknown }).code : undefined
      const safeCode = typeof code === "string" && /^[A-Z0-9_]{2,20}$/.test(code) ? " code=" + code : ""
      console.error("Operation failed." + safeCode)
    }
    process.exitCode = 1
  })
}
