import crypto from "crypto";
import nodemailer from "nodemailer";
import { sql } from "@/lib/database";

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

  await transporter.sendMail({
    from: `"Motocart" <${process.env.EMAIL_USER}>`,
    to: email,
    subject: "Verify your email address",
    html: `<p>Your Motocart verification code is:</p>
           <h2 style="color: #333; letter-spacing: 2px;">${otp}</h2>
           <p>This code will expire in 5 minutes.</p>`,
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
