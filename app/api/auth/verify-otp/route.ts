
import { NextResponse } from "next/server";
import { isValidSignupEmail } from "@/lib/config/signup";
import { sql } from "@/lib/database";
import { cookies } from "next/headers";
import { SignJWT } from "jose";
import {
  clearRegistrationSession,
  readRegistrationSession,
  requireRegistrationStorage,
} from "@/lib/auth/registration-session";
import { MAX_OTP_ATTEMPTS, verifyOTPHash } from "@/lib/otp";

const JWT_SECRET = new TextEncoder().encode(process.env.JWT_SECRET || "your-secret-key-change-in-production");

async function ensureAuthSchema() {
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(255),
      phone VARCHAR(20),
      email_verified TIMESTAMP,
      image TEXT,
      password_hash VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
}

export async function POST(request: Request) {
  try {
    await ensureAuthSchema();
    await requireRegistrationStorage();

    const { email, otp, name } = await request.json();
    const normalizedEmail = (email || "").trim();
    const normalizedOtp = (otp || "").trim();

    if (!normalizedEmail || !normalizedOtp) {
      return NextResponse.json({ error: "Email and OTP are required" }, { status: 400 });
    }

    if (!isValidSignupEmail(normalizedEmail)) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }

    const [otpRecord] = await sql`
      SELECT * FROM user_otps
      WHERE LOWER(email) = LOWER(${normalizedEmail})
        AND expires_at > NOW()
        AND is_used = FALSE
      ORDER BY created_at DESC
      LIMIT 1
    `;

    if (!otpRecord) {
      return NextResponse.json({ error: "Invalid or expired OTP" }, { status: 400 });
    }

    if ((otpRecord.attempts ?? 0) >= MAX_OTP_ATTEMPTS) {
      await sql`DELETE FROM user_otps WHERE id = ${otpRecord.id}`;
      return NextResponse.json(
        { error: "Too many failed attempts. Please request a new code." },
        { status: 429 }
      );
    }

    const isValid = otpRecord.otp_hash
      ? verifyOTPHash(normalizedOtp, otpRecord.otp_hash)
      : otpRecord.otp_code === normalizedOtp;

    if (!isValid) {
      await sql`
        UPDATE user_otps
        SET attempts = COALESCE(attempts, 0) + 1
        WHERE id = ${otpRecord.id}
      `;
      return NextResponse.json({ error: "Invalid verification code" }, { status: 400 });
    }

    const consumed = await sql`
      DELETE FROM user_otps
      WHERE id = ${otpRecord.id} AND is_used = FALSE AND expires_at > NOW()
      RETURNING id
    `;
    if (consumed.length === 0) {
      return NextResponse.json({ error: "Invalid or expired OTP" }, { status: 400 });
    }
    await sql`DELETE FROM user_otps WHERE LOWER(email) = LOWER(${normalizedEmail})`;

    const existingUsers = await sql`
      SELECT id, email, phone, name, email_verified, created_at, image
      FROM users
      WHERE LOWER(email) = LOWER(${normalizedEmail})
      LIMIT 1
    `;

    let user;
    let requiresPasswordSetup = false;
    if (existingUsers.length > 0) {
      const existing = existingUsers[0];
      const sessionHash = await readRegistrationSession(existing.id, existing.email);

      // Pre-verification password handling: retain only the password supplied
      // by the registration session that completes verification.
      const [updated] = await sql`
        WITH pending AS (
          SELECT password_hash, name
          FROM pending_registrations
          WHERE session_hash = ${sessionHash ?? ""}
            AND user_id = ${existing.id}
            AND LOWER(email) = LOWER(${existing.email})
            AND expires_at > NOW()
          LIMIT 1
        ),
        updated AS (
          UPDATE users u
          SET email_verified = COALESCE(u.email_verified, CURRENT_TIMESTAMP),
              password_hash = CASE
                WHEN u.email_verified IS NOT NULL THEN u.password_hash
                ELSE (SELECT password_hash FROM pending)
              END,
              name = COALESCE(
                ${name || null}::varchar,
                CASE WHEN u.email_verified IS NULL THEN (SELECT name FROM pending) ELSE NULL END,
                u.name
              ),
              updated_at = CURRENT_TIMESTAMP
          WHERE u.id = ${existing.id}
            AND LOWER(u.email) = LOWER(${normalizedEmail})
          RETURNING u.id, u.email, u.phone, u.name, u.email_verified, u.created_at, u.image, u.password_hash
        ),
        removed AS (
          DELETE FROM pending_registrations
          WHERE user_id IN (SELECT id FROM updated)
          RETURNING id
        )
        SELECT * FROM updated
      `;
      if (!updated) {
        return NextResponse.json({ error: "Failed to verify OTP" }, { status: 500 });
      }
      user = updated;
      requiresPasswordSetup = !existing.email_verified && !updated.password_hash;
    } else {
      const [created] = await sql`
        INSERT INTO users (email, name, email_verified)
        VALUES (${normalizedEmail}, ${name || null}, CURRENT_TIMESTAMP)
        RETURNING id, email, phone, name, email_verified, created_at, image
      `;
      user = created;
    }

    const token = await new SignJWT({
      userId: user.id,
      email: user.email,
      phone: user.phone,
      name: user.name,
    })
      .setProtectedHeader({ alg: "HS256" })
      .setExpirationTime("7d")
      .sign(JWT_SECRET);

    const cookieStore = await cookies();
    cookieStore.set("auth-token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60,
      path: "/",
    });

    await clearRegistrationSession();

    return NextResponse.json({
      success: true,
      ...(requiresPasswordSetup ? { requiresPasswordSetup: true } : {}),
      user: {
        id: user.id,
        email: user.email,
        phone: user.phone,
        name: user.name,
        isVerified: !!user.email_verified,
        createdAt: user.created_at,
        image: user.image,
      },
    });
  } catch (error) {
    console.error("Error verifying OTP:", error);
    return NextResponse.json({ error: "Failed to verify OTP" }, { status: 500 });
  }
}
