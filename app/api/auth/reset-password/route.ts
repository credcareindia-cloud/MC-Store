import { NextResponse } from "next/server"
import { sql } from "@/lib/database"
import bcrypt from "bcryptjs"
import crypto from "crypto"
import { requireRegistrationTable } from "@/lib/auth/registration-session"

export async function POST(request: Request) {
  try {
    const { token, password } = await request.json()

    if (!token || !password) {
      return NextResponse.json({ error: "Token and password are required" }, { status: 400 })
    }

    if (password.length < 6) {
      return NextResponse.json({ error: "Password must be at least 6 characters" }, { status: 400 })
    }

    const tokenHash = crypto.createHash("sha256").update(token).digest("hex")

    // Check if token exists and is not expired
    const users = await sql`
      SELECT id, reset_token_expiry
      FROM users
      WHERE reset_token = ${tokenHash}
      AND reset_token_expiry > NOW()
      LIMIT 1
    `

    if (users.length === 0) {
      return NextResponse.json({
        error: "Invalid or expired reset token"
      }, { status: 400 })
    }

    const user = users[0]

    // Hash the new password
    const hashedPassword = await bcrypt.hash(password, 12)

    // The emailed reset link confirms control of the email address.
    await requireRegistrationTable();
    const updated = await sql`
      WITH updated AS (
        UPDATE users
        SET password_hash = ${hashedPassword},
            email_verified = CASE
              WHEN email IS NOT NULL THEN COALESCE(email_verified, CURRENT_TIMESTAMP)
              ELSE email_verified
            END,
            reset_token = NULL,
            reset_token_expiry = NULL,
            updated_at = NOW()
        WHERE id = ${user.id}
          AND reset_token = ${tokenHash}
          AND reset_token_expiry > NOW()
        RETURNING id
      ),
      removed AS (
        DELETE FROM pending_registrations
        WHERE user_id IN (SELECT id FROM updated)
        RETURNING id
      )
      SELECT id FROM updated
    `;

    if (updated.length === 0) {
      return NextResponse.json({
        error: "Invalid or expired reset token"
      }, { status: 400 });
    }

    return NextResponse.json({
      success: true,
      message: "Password has been successfully reset"
    })

  } catch (error) {
    console.error("Error resetting password:", error)
    return NextResponse.json(
      { error: "Failed to reset password" },
      { status: 500 }
    )
  }
}