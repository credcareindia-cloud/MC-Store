import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { cookies } from "next/headers";
import { sql } from "@/lib/database";
import { resolveStrictJwtSecret } from "@/lib/auth/privileged-session";

export const REGISTRATION_COOKIE = "registration-session";
export const REGISTRATION_SESSION_SECONDS = 30 * 60;

function registrationKey(): Buffer {
  const secret = resolveStrictJwtSecret();
  if (!secret) {
    throw new Error("Authentication service is unavailable");
  }
  return createHmac("sha256", secret).update("mc-store:pending-registration:v1").digest();
}

function hashNonce(nonce: string): string {
  return createHash("sha256").update(nonce).digest("hex");
}

function cookieOptions(maxAge: number) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax" as const,
    maxAge,
    path: "/",
  };
}

export async function requireRegistrationTable(): Promise<void> {
  // Require the separately applied database migration.
  await sql`SELECT id, user_id, email, session_hash, name, password_hash, expires_at, created_at
           FROM pending_registrations LIMIT 0`;
}

export async function requireRegistrationStorage(): Promise<void> {
  registrationKey();
  await requireRegistrationTable();
}

export async function startRegistrationSession(input: {
  userId: number;
  email: string;
  name: string | null;
  passwordHash: string;
}): Promise<void> {
  const key = registrationKey();
  const nonce = randomBytes(32).toString("base64url");
  const email = input.email.toLowerCase();
  const encoded = Buffer.from(JSON.stringify({
    purpose: "pending-registration",
    uid: input.userId,
    email,
    nonce,
    exp: Math.floor(Date.now() / 1000) + REGISTRATION_SESSION_SECONDS,
  })).toString("base64url");
  const signature = createHmac("sha256", key).update(encoded).digest("base64url");

  await sql`DELETE FROM pending_registrations WHERE expires_at <= NOW()`;

  await sql`
    INSERT INTO pending_registrations (user_id, email, session_hash, name, password_hash, expires_at)
    VALUES (
      ${input.userId},
      ${email},
      ${hashNonce(nonce)},
      ${input.name},
      ${input.passwordHash},
      NOW() + (${REGISTRATION_SESSION_SECONDS}::int * INTERVAL '1 second')
    )
  `;

  // Keep a bounded number of pending registrations per account.
  await sql`
    DELETE FROM pending_registrations
    WHERE user_id = ${input.userId}
      AND id NOT IN (
        SELECT id FROM pending_registrations
        WHERE user_id = ${input.userId}
        ORDER BY id DESC
        LIMIT 5
      )
  `;

  const cookieStore = await cookies();
  cookieStore.set(
    REGISTRATION_COOKIE,
    `${encoded}.${signature}`,
    cookieOptions(REGISTRATION_SESSION_SECONDS)
  );
}

export async function readRegistrationSession(
  userId: number,
  email: string
): Promise<string | null> {
  const key = registrationKey();
  const cookieStore = await cookies();
  const token = cookieStore.get(REGISTRATION_COOKIE)?.value;
  if (!token || token.length > 4096) return null;

  try {
    const parts = token.split(".");
    if (parts.length !== 2) return null;
    const [encoded, signature] = parts;
    const expected = createHmac("sha256", key).update(encoded).digest("base64url");
    const actualBytes = Buffer.from(signature);
    const expectedBytes = Buffer.from(expected);
    if (actualBytes.length !== expectedBytes.length || !timingSafeEqual(actualBytes, expectedBytes)) {
      return null;
    }

    const payload = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
    if (
      payload.purpose !== "pending-registration" ||
      payload.uid !== userId ||
      payload.email !== email.toLowerCase() ||
      typeof payload.exp !== "number" ||
      payload.exp <= Math.floor(Date.now() / 1000) ||
      typeof payload.nonce !== "string" ||
      !payload.nonce
    ) {
      return null;
    }
    return hashNonce(payload.nonce);
  } catch {
    return null;
  }
}

export async function clearRegistrationSession(): Promise<void> {
  const cookieStore = await cookies();
  if (cookieStore.get(REGISTRATION_COOKIE)) {
    cookieStore.set(REGISTRATION_COOKIE, "", cookieOptions(0));
  }
}
