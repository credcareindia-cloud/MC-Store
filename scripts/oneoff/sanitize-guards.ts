import fs from "node:fs"
import path from "node:path"
import tls from "node:tls"
import { spawnSync } from "node:child_process"
import type pg from "pg"

export class GuardError extends Error {}

function fail(message: string): never {
  throw new GuardError(message)
}

export interface ConnectionTarget {
  config: pg.ClientConfig
  endpoint: string
}

export function parseConnection(url: string): ConnectionTarget {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return fail("DATABASE_URL is not a valid URL.")
  }
  if (parsed.protocol !== "postgres:" && parsed.protocol !== "postgresql:") {
    return fail("DATABASE_URL must be a PostgreSQL URL.")
  }
  if (parsed.hash) return fail("DATABASE_URL must not contain a fragment.")

  const allowed = new Set(["sslmode", "channel_binding", "application_name", "connect_timeout"])
  const seen = new Set<string>()
  for (const [rawKey, value] of parsed.searchParams) {
    const key = rawKey.toLowerCase()
    if (key === "host" || key === "hostaddr") {
      return fail("DATABASE_URL rejected: host and hostaddr query overrides are not allowed.")
    }
    if (key.replace(/[_-]/g, "") === "rejectunauthorized") {
      return fail("DATABASE_URL rejected: TLS verification overrides are not allowed.")
    }
    if (seen.has(key)) return fail("DATABASE_URL rejected: duplicate connection options.")
    seen.add(key)
    if (key === "sslmode") {
      if (value !== "verify-full" && value !== "require") {
        return fail("DATABASE_URL rejected: only verified TLS with sslmode=verify-full or sslmode=require is allowed.")
      }
    }
    if (!allowed.has(rawKey)) return fail("DATABASE_URL rejected: unsupported connection option.")
  }

  let host: string
  let database: string
  let user: string
  let password: string
  try {
    host = decodeURIComponent(parsed.hostname)
    database = decodeURIComponent(parsed.pathname.slice(1))
    user = decodeURIComponent(parsed.username)
    password = decodeURIComponent(parsed.password)
  } catch {
    return fail("DATABASE_URL contains invalid encoding.")
  }
  if (!host) return fail("DATABASE_URL must specify a host.")
  if (!database || database.includes("/")) return fail("DATABASE_URL must specify a database.")
  if (!user) return fail("DATABASE_URL must specify a user.")
  if (host === "[::1]") host = "::1"

  const socket = host.startsWith("/")
  const local = socket || host === "localhost" || host === "127.0.0.1" || host === "::1"
  if (!local && /[,\s/]/.test(host)) return fail("DATABASE_URL rejected: invalid host.")
  const mode = parsed.searchParams.get("sslmode")
  if (!local && mode !== "verify-full" && mode !== "require") {
    return fail("DATABASE_URL rejected: non-local hosts require sslmode=verify-full or sslmode=require.")
  }
  if (!local && process.env.NODE_TLS_REJECT_UNAUTHORIZED === "0") {
    return fail("Connection rejected: TLS certificate verification is disabled in the environment.")
  }

  const port = parsed.port ? Number(parsed.port) : 5432
  const config: pg.ClientConfig = {
    host,
    port,
    database,
    user,
    password,
    connectionTimeoutMillis: 10000,
    ssl: local ? false : {
      ca: Array.from(new Set([
        ...tls.rootCertificates,
        ...(typeof tls.getCACertificates === "function" ? tls.getCACertificates("default") : []),
        ...(typeof tls.getCACertificates === "function" ? tls.getCACertificates("system") : []),
      ])),
      rejectUnauthorized: true,
      servername: host,
      checkServerIdentity: (_name: string, cert) => tls.checkServerIdentity(host, cert),
    },
  }

  const normalizedHost = host.toLowerCase()
  const first = normalizedHost.split(".")[0]
  const endpoint = /^ep-[a-z0-9-]+$/.test(first)
    ? first.replace(/-pooler$/, "")
    : (socket ? "unix:" + path.resolve(host) : normalizedHost) + ":" + port
  return { config, endpoint }
}

export function assertOutsideGitWorktree(target: string): void {
  const abs = path.resolve(target)
  let existing = abs
  while (!fs.existsSync(existing)) {
    const parent = path.dirname(existing)
    if (parent === existing) break
    existing = parent
  }
  const realExisting = fs.realpathSync(existing)
  const real = path.resolve(realExisting, path.relative(existing, abs))

  for (const candidate of [abs, real]) {
    let current = candidate
    while (true) {
      try {
        fs.lstatSync(path.join(current, ".git"))
        return fail("Refusing to write cleanup files inside a Git worktree.")
      } catch (e) {
        if (e instanceof GuardError) throw e
        if ((e as NodeJS.ErrnoException).code !== "ENOENT" && (e as NodeJS.ErrnoException).code !== "ENOTDIR") {
          return fail("Could not verify that the output directory is outside a Git worktree.")
        }
      }
      const parent = path.dirname(current)
      if (parent === current) break
      current = parent
    }
  }

  let dir = realExisting
  try {
    if (!fs.statSync(dir).isDirectory()) dir = path.dirname(dir)
  } catch {
    return fail("Could not verify the output directory.")
  }
  const env = { ...process.env }
  delete env.GIT_DIR
  delete env.GIT_WORK_TREE
  const git = spawnSync("git", ["-C", dir, "rev-parse", "--is-inside-work-tree"], {
    encoding: "utf8",
    env,
    stdio: ["ignore", "pipe", "pipe"],
  })
  if (git.status === 0 && git.stdout.trim() === "true") {
    return fail("Refusing to write cleanup files inside a Git worktree.")
  }
}

export interface Queryable {
  query(text: string, values?: unknown[]): Promise<{ rows: any[] }>
}

export interface PrivilegeReport {
  ok: boolean
  lines: string[]
}

/** Check the connected role and all effective and PUBLIC privileges. */
export async function checkPrivileges(
  client: Queryable,
  expectedRole: string,
  requireUpdate: boolean,
  print: (line: string) => void = console.log
): Promise<PrivilegeReport> {
  const lines: string[] = []
  let ok = true
  const add = (passed: boolean, message: string, info = false) => {
    if (!passed) ok = false
    const line = "privilege " + (info ? "info" : passed ? "ok" : "FAIL") + ": " + message
    lines.push(line)
    print(line)
  }

  const who = await client.query(
    "SELECT current_user::text AS current_user, session_user::text AS session_user, " +
    "r.oid::text AS oid, r.rolsuper, r.rolcreaterole, r.rolcreatedb, r.rolreplication, r.rolbypassrls " +
    "FROM pg_roles r WHERE r.rolname = current_user"
  )
  const role = who.rows[0]
  if (!role) {
    add(false, "could not determine the connected role")
    return { ok, lines }
  }
  const matched = role.current_user === expectedRole && role.session_user === expectedRole
  add(matched, matched ? "connected role matches the expected restricted role" : "connected role does not match the expected restricted role " + expectedRole)
  if (!matched) return { ok, lines }

  for (const attr of ["rolsuper", "rolcreaterole", "rolcreatedb", "rolreplication", "rolbypassrls"]) {
    add(!role[attr], (attr === "rolsuper" ? "superuser" : attr.replace("rol", "")) + (role[attr] ? " is enabled" : " is disabled"))
  }

  const memberships = await client.query(
    "WITH RECURSIVE member_roles AS (" +
    " SELECT m.roleid FROM pg_auth_members m WHERE m.member = $1::oid" +
    " UNION SELECT m.roleid FROM pg_auth_members m JOIN member_roles p ON m.member = p.roleid" +
    ") SELECT r.rolname FROM member_roles p JOIN pg_roles r ON r.oid = p.roleid ORDER BY 1",
    [role.oid]
  )
  add(
    memberships.rows.length === 0,
    memberships.rows.length === 0
      ? "no role memberships"
      : "unexpected role memberships: " + memberships.rows.map((r) => r.rolname).join(", ")
  )

  const db = await client.query(
    "SELECT d.datdba = $1::oid AS owns_database, " +
    "has_database_privilege(current_user, d.oid, 'CREATE') AS can_create, " +
    "has_database_privilege(current_user, d.oid, 'TEMP') AS can_temp, " +
    "(SELECT count(*)::int FROM pg_namespace n WHERE n.nspowner = $1::oid) AS owned_schemas " +
    "FROM pg_database d WHERE d.datname = current_database()",
    [role.oid]
  )
  const d = db.rows[0]
  add(!d.owns_database && !d.can_create, d.owns_database || d.can_create ? "database ownership or CREATE privilege" : "no database ownership or CREATE privilege")
  add(d.owned_schemas === 0, d.owned_schemas === 0 ? "no owned schemas" : "owns " + d.owned_schemas + " schema(s)")
  if (d.can_temp) add(true, "default database TEMP privilege is present; temporary tables only", true)

  const schemas = await client.query(
    "SELECT n.nspname, has_schema_privilege(current_user, n.oid, 'CREATE') AS can_create " +
    "FROM pg_namespace n WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'"
  )
  const createSchemas = schemas.rows.filter((s) => s.can_create).map((s) => s.nspname)
  add(createSchemas.length === 0, createSchemas.length === 0 ? "no schema CREATE privilege" : "schema CREATE privilege: " + createSchemas.join(", "))

  const version = await client.query("SELECT current_setting('server_version_num')::int AS v")
  const tablePrivs = ["SELECT", "INSERT", "UPDATE", "DELETE", "TRUNCATE", "REFERENCES", "TRIGGER"]
  if (version.rows[0].v >= 170000) tablePrivs.push("MAINTAIN")

  const relations = await client.query(
    "WITH rel AS (" +
    " SELECT c.oid, c.relname, c.relkind, c.relowner, c.relacl, n.nspname " +
    " FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace " +
    " WHERE c.relkind IN ('r','p','v','m','f','S') " +
    " AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_'" +
    ") " +
    "SELECT r.nspname, r.relname, ''::text AS column_name, 'table' AS scope, p.priv, " +
    " false AS grantable, false AS is_public " +
    "FROM rel r CROSS JOIN unnest($1::text[]) AS p(priv) " +
    "WHERE r.relkind <> 'S' AND has_table_privilege(current_user, r.oid, p.priv) " +
    "UNION ALL " +
    "SELECT r.nspname, r.relname, '', 'sequence', p.priv, false, false " +
    "FROM rel r CROSS JOIN unnest(ARRAY['USAGE','SELECT','UPDATE']) AS p(priv) " +
    "WHERE r.relkind = 'S' AND has_sequence_privilege(current_user, r.oid, p.priv) " +
    "UNION ALL " +
    "SELECT r.nspname, r.relname, a.attname::text, 'column', p.priv, false, false " +
    "FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped " +
    "CROSS JOIN unnest(ARRAY['SELECT','INSERT','UPDATE','REFERENCES']) AS p(priv) " +
    "WHERE r.relkind <> 'S' AND has_column_privilege(current_user, r.oid, a.attnum, p.priv) " +
    "UNION ALL " +
    "SELECT r.nspname, r.relname, '', 'owner', 'OWNER', false, false " +
    "FROM rel r WHERE r.relowner = $2::oid " +
    "UNION ALL " +
    "SELECT r.nspname, r.relname, '', 'acl', x.privilege_type, x.is_grantable, x.grantee = 0 " +
    "FROM rel r CROSS JOIN LATERAL aclexplode(r.relacl) x " +
    "WHERE x.grantee = 0 OR (x.grantee = $2::oid AND x.is_grantable) " +
    "UNION ALL " +
    "SELECT r.nspname, r.relname, a.attname::text, 'column-acl', x.privilege_type, x.is_grantable, x.grantee = 0 " +
    "FROM rel r JOIN pg_attribute a ON a.attrelid = r.oid AND a.attnum > 0 AND NOT a.attisdropped " +
    "CROSS JOIN LATERAL aclexplode(a.attacl) x " +
    "WHERE x.grantee = 0 OR (x.grantee = $2::oid AND x.is_grantable)",
    [tablePrivs, role.oid]
  )

  const allowedColumn = (r: any): boolean => {
    if (r.nspname !== "public") return false
    const data = r.relname === "carts" ? "cart_data" : r.relname === "wishlists" ? "product_data" : null
    if (!data) return false
    if (r.priv === "SELECT") return r.column_name === "id" || r.column_name === data
    if (r.priv === "UPDATE") return r.column_name === data
    return false
  }

  let unexpected = 0
  const present = new Set<string>()
  for (const r of relations.rows) {
    const name = r.nspname + "." + r.relname + (r.column_name ? "." + r.column_name : "")
    if (r.scope === "column" && allowedColumn(r)) {
      // has_column_privilege also reflects table-wide grants; those are reported separately.
      present.add(r.priv + " " + name)
      continue
    }
    unexpected++
    add(false, (r.is_public ? "PUBLIC grant " : "") + "unexpected " + r.priv +
      (r.grantable ? " WITH GRANT OPTION" : "") + " on " + name +
      (r.scope === "table" ? " (whole table)" : ""))
  }
  if (unexpected === 0) add(true, "no unexpected table, column, sequence or PUBLIC grants")

  for (const [table, data] of [["carts", "cart_data"], ["wishlists", "product_data"]]) {
    const exists = await client.query("SELECT to_regclass($1) IS NOT NULL AS present", ["public." + table])
    if (!exists.rows[0].present) continue
    for (const col of ["id", data]) {
      const key = "SELECT public." + table + "." + col
      add(present.has(key), key + (present.has(key) ? "" : " is missing"))
    }
    const key = "UPDATE public." + table + "." + data
    if (present.has(key)) add(true, key)
    else if (requireUpdate) add(false, key + " is missing")
    else add(true, key + " is absent; allowed for dry run", true)
  }

  const defaults = await client.query(
    "SELECT DISTINCT x.privilege_type, d.defaclobjtype, x.grantee = 0 AS is_public " +
    "FROM pg_default_acl d CROSS JOIN LATERAL aclexplode(d.defaclacl) x " +
    "WHERE (x.grantee = $1::oid OR x.grantee = 0) AND d.defaclobjtype IN ('r','S','n')",
    [role.oid]
  )
  for (const r of defaults.rows) {
    add(false, "unexpected default privilege " + r.privilege_type + (r.is_public ? " granted to PUBLIC" : ""))
  }

  const unsafeFunctions = await client.query(
    "SELECT n.nspname, p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace " +
    "WHERE p.prosecdef AND n.nspname <> 'information_schema' AND n.nspname !~ '^pg_' " +
    "AND has_function_privilege(current_user, p.oid, 'EXECUTE')"
  )
  if (unsafeFunctions.rows.length > 0) {
    add(false, "executable SECURITY DEFINER function(s): " + unsafeFunctions.rows.map((r) => r.nspname + "." + r.proname).join(", "))
  }

  const status = "privilege report: " + (ok ? "passed" : "failed")
  lines.push(status)
  print(status)
  return { ok, lines }
}

export interface DatabaseIdentity {
  endpoint: string
  database: string
  neon_branch?: string | null
}

export function assertSameDatabase(saved: Partial<DatabaseIdentity> | null | undefined, current: DatabaseIdentity, label: string): void {
  if (
    !saved ||
    typeof saved.endpoint !== "string" || !saved.endpoint ||
    saved.endpoint !== current.endpoint ||
    saved.database !== current.database ||
    (saved.neon_branch ?? null) !== (current.neon_branch ?? null)
  ) {
    fail(label + " does not match the connected database endpoint and database name.")
  }
}
