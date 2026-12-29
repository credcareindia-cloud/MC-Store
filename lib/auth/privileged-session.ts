import { jwtVerify, type JWTPayload } from "jose"

export type SessionRole = "admin" | "owner" | "staff" | "customer" | "user" | string

export interface VerifiedSessionActor {
  userId: number
  role: SessionRole
}

const RETIRED_DEFAULT_SECRETS = new Set([
  "changeme",
  "secret",
  "password",
  "jwtsecret",
  "defaultsecret",
])

const INVALID_CONFIGURATION_MARKERS = [
  ["your", "secret"].join(""),
  ["your", "jwt"].join(""),
  ["your", "key"].join(""),
  ["change", "inproduction"].join(""),
  ["change", "me"].join(""),
  ["replace", "me"].join(""),
  ["replace", "this"].join(""),
  ["default", "secret"].join(""),
  ["default", "jwt"].join(""),
  ["default", "key"].join(""),
  ["fallback", "secret"].join(""),
  ["dev", "secret"].join(""),
  ["development", "secret"].join(""),
  ["my", "secret"].join(""),
  ["my", "supersecret"].join(""),
  ["placeholder"].join(""),
  ["example", "secret"].join(""),
  ["secret", "example"].join(""),
]

const MIN_JWT_SECRET_LENGTH = 32
const PRIVILEGED_ROLES = new Set(["admin", "owner"])

/**
 * Resolve the JWT signing secret strictly (fail-closed).
 * Refuses missing, short, or known placeholder defaults so privileged
 * endpoints can never verify tokens forged with a public literal.
 */
export function resolveStrictJwtSecret(...args: [] | [rawSecret: string | undefined]): Uint8Array | null {
  const rawSecret = args.length === 0 ? process.env.JWT_SECRET : args[0]
  if (!rawSecret || typeof rawSecret !== "string") return null
  const trimmed = rawSecret.trim()
  if (trimmed.length < MIN_JWT_SECRET_LENGTH) return null

  const normalized = trimmed.toLowerCase().replace(/[^a-z0-9]/g, "")
  if (RETIRED_DEFAULT_SECRETS.has(normalized)) return null
  if (INVALID_CONFIGURATION_MARKERS.some((marker) => normalized.includes(marker))) return null
  if (new Set(trimmed).size < 8) return null

  return new TextEncoder().encode(trimmed)
}

/** Get the validated signing key, or fail when the server configuration is invalid. */
export function requireJwtSecret(): Uint8Array {
  const key = resolveStrictJwtSecret()
  if (!key) throw new Error("Authentication service is unavailable")
  return key
}

async function verifyJwtWithOptions(token: string, key: Uint8Array): Promise<JWTPayload> {
  const { payload } = await jwtVerify(token, key, { algorithms: ["HS256"], requiredClaims: ["exp"] })
  return payload
}

/** Verify an HS256 session token with a required expiration and return its payload. */
export async function verifyJwtPayload(token: string): Promise<JWTPayload> {
  return verifyJwtWithOptions(token, requireJwtSecret())
}

/** Return a generic response before a route performs any work with invalid configuration. */
export function jwtConfigurationErrorResponse(): Response | null {
  try {
    requireJwtSecret()
    return null
  } catch {
    return Response.json(
      { error: "Authentication service is unavailable" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    )
  }
}

/**
 * True only for a server-verified admin or owner session.
 */
export function isPrivilegedActor(actor: VerifiedSessionActor | null | undefined): actor is VerifiedSessionActor {
  if (!actor) return false
  if (!Number.isInteger(actor.userId) || actor.userId <= 0) return false
  return typeof actor.role === "string" && PRIVILEGED_ROLES.has(actor.role.toLowerCase())
}

/**
 * Verify the signed `auth-token` JWT issued by the server auth layer.
 * Never trusts client flags, query params, or unverified headers.
 */
export async function verifySessionToken(
  token: string | null | undefined,
  rawSecret: string | undefined = process.env.JWT_SECRET
): Promise<VerifiedSessionActor | null> {
  if (!token || typeof token !== "string") return null
  const secretKey = resolveStrictJwtSecret(rawSecret)
  if (!secretKey) return null

  try {
    const payload = await verifyJwtWithOptions(token, secretKey)
    const userId = typeof payload.userId === "number" ? payload.userId : Number(payload.userId)
    if (!Number.isInteger(userId) || userId <= 0) return null
    const role = typeof payload.role === "string" ? payload.role.trim().toLowerCase() : "customer"
    return { userId, role }
  } catch {
    return null
  }
}

/**
 * Parse a specific cookie value from a Cookie header string.
 */
export function readCookieFromHeader(cookieHeader: string | null | undefined, name: string): string | null {
  if (!cookieHeader) return null
  const pairs = cookieHeader.split(";")
  for (const pair of pairs) {
    const eqIdx = pair.indexOf("=")
    if (eqIdx === -1) continue
    const key = pair.slice(0, eqIdx).trim()
    if (key === name) {
      return decodeURIComponent(pair.slice(eqIdx + 1).trim())
    }
  }
  return null
}

/**
 * Resolve the authenticated actor from an incoming Request's `auth-token` cookie.
 * Query params (e.g. ?includeCost=true) and custom headers (e.g. x-role: admin) are ignored.
 */
export async function resolveRequestActor(
  request: Request,
  rawSecret: string | undefined = process.env.JWT_SECRET
): Promise<VerifiedSessionActor | null> {
  const token = readCookieFromHeader(request.headers.get("cookie"), "auth-token")
  return verifySessionToken(token, rawSecret)
}
