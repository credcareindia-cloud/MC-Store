import { isIP } from "node:net"

// Per-instance counters. Each server instance keeps its own counts.
const WINDOW_MS = 10 * 60 * 1000
const MAX_ENTRIES = 10000

export const UPLOAD_RATE_LIMITS = {
  windowMs: WINDOW_MS,
  perUser: 20,
  perIp: 60,
}

type Entry = { count: number; resetAt: number }
const entries = new Map<string, Entry>()
let lastCleanup = 0

function consume(key: string, limit: number): number {
  const now = Date.now()
  let entry = entries.get(key)

  if (entry && entry.resetAt <= now) {
    entries.delete(key)
    entry = undefined
  }

  if (!entry) {
    if (entries.size >= MAX_ENTRIES) {
      if (now - lastCleanup >= 1000) {
        lastCleanup = now
        entries.forEach((value, existingKey) => {
          if (value.resetAt <= now) entries.delete(existingKey)
        })
      }
      if (entries.size >= MAX_ENTRIES) return 60
    }
    entry = { count: 0, resetAt: now + WINDOW_MS }
    entries.set(key, entry)
  }

  if (entry.count >= limit) {
    return Math.max(1, Math.ceil((entry.resetAt - now) / 1000))
  }
  entry.count++
  return 0
}

function clientIp(request: Request): string {
  // The hosting platform sets these headers for incoming requests.
  const candidates = [
    request.headers.get("x-vercel-forwarded-for"),
    request.headers.get("x-real-ip"),
    request.headers.get("x-forwarded-for"),
  ]
  for (const candidate of candidates) {
    if (!candidate) continue
    const ip = candidate.split(",")[0].trim()
    if (isIP(ip)) return ip.toLowerCase()
  }
  return "unknown"
}

/** Returns seconds until retry, or 0 when the request is allowed. */
export function limitUploadByIp(request: Request): number {
  return consume("ip:" + clientIp(request), UPLOAD_RATE_LIMITS.perIp)
}

/** Returns seconds until retry, or 0 when the request is allowed. */
export function limitUploadByUser(userId: number): number {
  return consume("user:" + String(userId), UPLOAD_RATE_LIMITS.perUser)
}
