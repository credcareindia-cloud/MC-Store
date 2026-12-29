import { NextResponse } from "next/server";
import { sql } from "@/lib/database";
import { cookies } from "next/headers";
import { SignJWT } from "jose";
import { MAX_OTP_ATTEMPTS, verifyOTPHash } from "@/lib/otp";
import { jwtConfigurationErrorResponse, requireJwtSecret } from "@/lib/auth/privileged-session";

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
  const configError = jwtConfigurationErrorResponse();
  if (configError) return configError;

  try {
    await ensureAuthSchema();

    const { email, otp, name } = await request.json();
    const normalizedEmail = (email || "").trim();
    const normalizedOtp = (otp || "").trim();

    if (!normalizedEmail || !normalizedOtp) {
      return NextResponse.json({ error: "Email and OTP are required" }, { status: 400 });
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

    await sql`DELETE FROM user_otps WHERE LOWER(email) = LOWER(${normalizedEmail})`;

    const existingUsers = await sql`
      SELECT id, email, phone, name, email_verified, created_at, image
      FROM users
      WHERE LOWER(email) = LOWER(${normalizedEmail})
      LIMIT 1
    `;

    let user;
    if (existingUsers.length > 0) {
      const [updated] = await sql`
        UPDATE users
        SET email_verified = CURRENT_TIMESTAMP,
            name = COALESCE(${name || null}, name),
            updated_at = CURRENT_TIMESTAMP
        WHERE id = ${existingUsers[0].id}
        RETURNING id, email, phone, name, email_verified, created_at, image
      `;
      user = updated;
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
      .sign(requireJwtSecret());

    const cookieStore = await cookies();
    cookieStore.set("auth-token", token, {
      httpOnly: true,
      secure: process.env.NODE_ENV === "production",
      sameSite: "lax",
      maxAge: 7 * 24 * 60 * 60,
      path: "/",
    });

    return NextResponse.json({
      success: true,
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
