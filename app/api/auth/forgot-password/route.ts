import { NextResponse } from "next/server"
import { sql } from "@/lib/database"
import nodemailer from 'nodemailer'
import crypto from 'crypto'
import path from 'path'
import { SITE_PHONE_DISPLAY, SITE_PHONE_E164 } from '@/lib/site-contact'

// Email configuration
const transporter = nodemailer.createTransport({
  service: 'gmail',
  auth: {
    user: process.env.EMAIL_USER,
    pass: process.env.EMAIL_PASS,
  },
})

export async function POST(request: Request) {
  try {
    const { email } = await request.json()

    if (!email) {
      return NextResponse.json({ error: "Email is required" }, { status: 400 })
    }

    // Check if user exists
    const users = await sql`
      SELECT id, name FROM users WHERE LOWER(email) = LOWER(${email.trim()}) LIMIT 1
    `

    if (users.length === 0) {
      // For security, don't reveal if email exists or not
      return NextResponse.json({
        success: true,
        message: "If an account with that email exists, we've sent a reset link."
      })
    }

    const user = users[0]

    // Generate reset token and store its SHA-256 hash
    const resetToken = crypto.randomBytes(32).toString('hex')
    const resetTokenHash = crypto.createHash('sha256').update(resetToken).digest('hex')

    // Store hashed reset token in database with DB-clock 1 hour expiry
    await sql`
      UPDATE users
      SET reset_token = ${resetTokenHash}, reset_token_expiry = NOW() + INTERVAL '1 hour'
      WHERE id = ${user.id}
    `

    // Create reset URL from environment variable
    const baseUrl = process.env.NEXT_PUBLIC_BASE_URL
    if (!baseUrl) {
      throw new Error("NEXT_PUBLIC_BASE_URL is not configured")
    }
    const resetUrl = `${baseUrl.replace(/\/$/, '')}/reset-password?token=${resetToken}`

    // Send reset email
    const emailHtml = `
      <!DOCTYPE html>
      <html lang="en">
      <head>
        <meta charset="utf-8" />
        <meta name="viewport" content="width=device-width, initial-scale=1.0" />
        <title>Reset Your Password - Motocart</title>
      </head>
      <body style="margin: 0; padding: 0; background-color: #f4f4f5; font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; color: #18181b;">
        <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="background-color: #f4f4f5; padding: 40px 16px;">
          <tr>
            <td align="center">
              <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="max-width: 560px; background-color: #ffffff; border-radius: 12px; border: 1px solid #e4e4e7; overflow: hidden;">
                <tr>
                  <td style="padding: 24px 32px; border-bottom: 1px solid #f4f4f5; text-align: left;">
                    <img src="cid:motocart-logo" alt="Motocart" height="32" style="display: block; height: 32px; width: auto; border: 0;" />
                  </td>
                </tr>
                <tr>
                  <td style="padding: 32px;">
                    <h1 style="margin: 0 0 16px 0; font-size: 22px; font-weight: 600; color: #18181b;">Reset your password</h1>
                    <p style="margin: 0 0 16px 0; font-size: 15px; line-height: 1.6; color: #3f3f46;">
                      Hi ${user.name || 'there'},
                    </p>
                    <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #3f3f46;">
                      We received a request to reset the password for your Motocart account associated with <strong>${email}</strong>. Click the button below to choose a new password.
                    </p>
                    <table role="presentation" cellspacing="0" cellpadding="0" style="margin: 0 0 24px 0;">
                      <tr>
                        <td style="border-radius: 8px; background-color: #dc2626;">
                          <a href="${resetUrl}" style="display: inline-block; padding: 12px 28px; font-size: 15px; font-weight: 600; color: #ffffff; text-decoration: none;">
                            Reset Password
                          </a>
                        </td>
                      </tr>
                    </table>
                    <p style="margin: 0 0 8px 0; font-size: 13px; color: #71717a;">
                      Or copy and paste this link into your browser:
                    </p>
                    <p style="margin: 0 0 24px 0; font-size: 13px; line-height: 1.5; word-break: break-all;">
                      <a href="${resetUrl}" style="color: #dc2626; text-decoration: underline;">${resetUrl}</a>
                    </p>
                    <div style="padding: 14px 16px; background-color: #fafafa; border: 1px solid #e4e4e7; border-radius: 8px; font-size: 13px; line-height: 1.5; color: #52525b;">
                      This link will expire in <strong>1 hour</strong> and can only be used once. If you didn't request a password reset, you can safely ignore this email.
                    </div>
                  </td>
                </tr>
                <tr>
                  <td style="padding: 20px 32px; background-color: #fafafa; border-top: 1px solid #f4f4f5; font-size: 12px; color: #71717a; text-align: center;">
                    Need help? Contact us at <a href="tel:${SITE_PHONE_E164}" style="color: #3f3f46; text-decoration: none;">${SITE_PHONE_DISPLAY}</a>
                    <br />
                    &copy; ${new Date().getFullYear()} Motocart. All rights reserved.
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </body>
      </html>
    `

    const mailOptions = {
      from: `"Motocart" <${process.env.EMAIL_USER}>`,
      to: email,
      subject: 'Reset Your Password - Motocart',
      html: emailHtml,
      attachments: [
        {
          filename: 'motocart-logo.png',
          path: path.join(process.cwd(), 'public', 'motocart-logo.png'),
          cid: 'motocart-logo',
        },
      ],
    }

    await transporter.sendMail(mailOptions)

    return NextResponse.json({
      success: true,
      message: "If an account with that email exists, we've sent a reset link."
    })

  } catch (error) {
    console.error("Error in forgot password:", error)
    return NextResponse.json(
      { error: "Failed to process password reset request" },
      { status: 500 }
    )
  }
}