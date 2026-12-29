import { cookies } from "next/headers"
import { jwtVerify } from "jose"
import type { SessionUser } from "@/lib/pricing/checkout-total"

/**
 * Session user for coupon validation, read from the auth-token cookie.
 * Returns null for guests or when the token cannot be verified.
 */
export async function getCouponSessionUser(): Promise<SessionUser | null> {
  try {
    const cookieStore = await cookies()
    const token = cookieStore.get("auth-token")?.value
    if (!token) return null
    const secret = process.env.JWT_SECRET
    if (!secret) return null
    const { payload } = await jwtVerify(token, new TextEncoder().encode(secret))
    if (payload.userId === undefined || payload.userId === null) return null
    return { userId: payload.userId as number | string, email: (payload.email as string) ?? null }
  } catch {
    return null
  }
}
