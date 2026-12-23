import crypto from "crypto";
import path from "path";
import nodemailer from "nodemailer";
import { sql } from "@/lib/database";
import { SITE_PHONE_DISPLAY, SITE_PHONE_E164 } from "@/lib/site-contact";

export const OTP_EXPIRY_MS = 5 * 60 * 1000; // 5 minutes
export const OTP_COOLDOWN_MS = 60 * 1000; // 60 seconds
export const MAX_OTP_ATTEMPTS = 5;

export function generateOTP(): string {
  return crypto.randomInt(100000, 1000000).toString();
}

export function hashOTP(otp: string): string {
  return crypto.createHash("sha256").update(otp).digest("hex");
}

export function verifyOTPHash(otp: string, storedHash: string): boolean {
  const inputHash = hashOTP(otp);
  const a = Buffer.from(inputHash, "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export async function sendOTPEmail(email: string, otp: string) {
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: process.env.EMAIL_USER,
      pass: process.env.EMAIL_PASS,
    },
  });

  const emailHtml = `
    <!DOCTYPE html>
    <html lang="en">
    <head>
      <meta charset="utf-8" />
      <meta name="viewport" content="width=device-width, initial-scale=1.0" />
      <title>Verify Your Email - Motocart</title>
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
                  <h1 style="margin: 0 0 16px 0; font-size: 22px; font-weight: 600; color: #18181b;">Verify your email address</h1>
                  <p style="margin: 0 0 24px 0; font-size: 15px; line-height: 1.6; color: #3f3f46;">
                    Use the verification code below to complete your Motocart account setup:
                  </p>
                  <div style="margin: 0 0 24px 0; padding: 18px 24px; background-color: #fafafa; border: 1px solid #e4e4e7; border-radius: 10px; text-align: center;">
                    <span style="font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #dc2626; font-family: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;">${otp}</span>
                  </div>
                  <div style="padding: 14px 16px; background-color: #fafafa; border: 1px solid #e4e4e7; border-radius: 8px; font-size: 13px; line-height: 1.5; color: #52525b;">
                    This code will expire in <strong>5 minutes</strong>. If you didn't create a Motocart account, you can safely ignore this email.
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
  `;

  await transporter.sendMail({
    from: `"Motocart" <${process.env.EMAIL_USER}>`,
    to: email,
    subject: "Verify your email address - Motocart",
    html: emailHtml,
    attachments: [
      {
        filename: "motocart-logo.png",
        path: path.join(process.cwd(), "public", "motocart-logo.png"),
        cid: "motocart-logo",
      },
    ],
  });
}

export async function issueOtpForEmail(email: string, enforceCooldown = true) {
  if (enforceCooldown) {
    const recent = await sql`
      SELECT created_at FROM user_otps
      WHERE LOWER(email) = LOWER(${email})
      ORDER BY created_at DESC
      LIMIT 1
    `;
    if (recent.length > 0) {
      const elapsed = Date.now() - new Date(recent[0].created_at).getTime();
      if (elapsed < OTP_COOLDOWN_MS) {
        const retryAfter = Math.ceil((OTP_COOLDOWN_MS - elapsed) / 1000);
        return { ok: false as const, retryAfter };
      }
    }
  }

  const otp = generateOTP();
  const otpHash = hashOTP(otp);

  await sql`DELETE FROM user_otps WHERE LOWER(email) = LOWER(${email})`;

  await sql`
    INSERT INTO user_otps (email, otp_hash, attempts, expires_at)
    VALUES (${email}, ${otpHash}, 0, NOW() + (${OTP_EXPIRY_MS} * INTERVAL '1 millisecond'))
  `;

  await sendOTPEmail(email, otp);

  return { ok: true as const };
}
