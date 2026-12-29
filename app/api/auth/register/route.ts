import { NextResponse } from "next/server";
import { requireRegistrationStorage, startRegistrationSession } from "@/lib/auth/registration-session";
import { sql } from "@/lib/database";
import bcrypt from "bcryptjs";
import { issueOtpForEmail } from "@/lib/otp";
import { EMAIL_SIGNUP_MESSAGE, isValidSignupEmail } from "@/lib/config/signup";

async function ensureAuthSchema() {
  await sql`
    CREATE TABLE IF NOT EXISTS users (
      id SERIAL PRIMARY KEY,
      email VARCHAR(255) UNIQUE,
      phone VARCHAR(50) UNIQUE,
      name VARCHAR(255),
      email_verified TIMESTAMP,
      image TEXT,
      password_hash VARCHAR(255),
      created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
    );
  `;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS password_hash VARCHAR(255);`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS phone VARCHAR(50);`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS email_verified TIMESTAMP;`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS image TEXT;`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;`;
  await sql`ALTER TABLE users ADD COLUMN IF NOT EXISTS updated_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP;`;
}

export async function POST(request: Request) {
  try {
    const body = await request.json();
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: EMAIL_SIGNUP_MESSAGE }, { status: 400 });
    }

    // Validate the primary identifier; never fall back from an invalid identifier.
    const rawIdentifier = body.identifier || body.email || body.phone || "";
    const identifier = typeof rawIdentifier === "string" ? rawIdentifier.trim() : "";
    if (!isValidSignupEmail(identifier)) {
      return NextResponse.json({ error: EMAIL_SIGNUP_MESSAGE }, { status: 400 });
    }

    const name = typeof body.name === "string" ? body.name.trim() : "";
    const password = body.password;

    if (!name || !password || typeof password !== "string") {
      return NextResponse.json({
        error: "Full Name, Email, and Password are required"
      }, { status: 400 });
    }

    if (password.length < 6) {
      return NextResponse.json({
        error: "Password must be at least 6 characters long"
      }, { status: 400 });
    }

    const email = identifier;

    await ensureAuthSchema();
    await requireRegistrationStorage();

    const existingEmail = await sql`
      SELECT id, email_verified FROM users WHERE LOWER(email) = LOWER(${email})
    `;
    if (existingEmail.length > 0 && existingEmail[0].email_verified) {
      return NextResponse.json({
        error: "An account with this email already exists"
      }, { status: 400 });
    }

    const saltRounds = 12;
    const passwordHash = await bcrypt.hash(password, saltRounds);

    let user;
    const existingUnverified = await sql`
      SELECT id, email, phone, name, email_verified, created_at
      FROM users
      WHERE LOWER(email) = LOWER(${email}) AND email_verified IS NULL
    `;
    if (existingUnverified.length > 0) {
      // Keep the existing account unchanged until verification.
      user = existingUnverified[0];
    } else {
      // Contact phone numbers are collected separately during checkout.
      const inserted = await sql`
        INSERT INTO users (email, phone, name, password_hash, email_verified)
        VALUES (${email}, NULL, ${name}, NULL, NULL)
        RETURNING id, email, phone, name, email_verified, created_at
      `;
      user = inserted[0];
    }

    await startRegistrationSession({
      userId: user.id,
      email: user.email,
      name,
      passwordHash,
    });

    await issueOtpForEmail(email, false);

    return NextResponse.json({
      success: true,
      requiresVerification: true,
      email: user.email,
    });
  } catch (error) {
    console.error("Error registering user:", error);
    return NextResponse.json({
      error: "Failed to register user"
    }, { status: 500 });
  }
}
