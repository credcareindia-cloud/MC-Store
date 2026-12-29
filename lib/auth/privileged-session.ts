import { jwtVerify } from "jose"

export type SessionRole = "admin" | "owner" | "staff" | "customer" | "user" | string

export interface VerifiedSessionActor {
  userId: number
  role: SessionRole
}

const RETIRED_DEFAULT_SECRETS = new Set([
  "your-secret-key-change-in-production",
  "changeme",
  "secret",
])

const PRIVILEGED_ROLES = new Set(["admin", "owner"])

/**
 * Resolve the JWT signing secret strictly (fail-closed).
 * Refuses missing, short, or known placeholder defaults so privileged
 * endpoints can never verify tokens forged with a public literal.
 */
export function resolveStrictJwtSecret(rawSecret: string | undefined = process.env.JWT_SECRET): Uint8Array | null {
  if (!rawSecret) return null
  const trimmed = rawSecret.trim()
  if (trimmed.length < 16) return null
  if (RETIRED_DEFAULT_SECRETS.has(trimmed)) return null
  return new TextEncoder().encode(trimmed)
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
    const { payload } = await jwtVerify(token, secretKey, { algorithms: ["HS256"], requiredClaims: ["exp"] })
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
