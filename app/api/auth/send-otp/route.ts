import { NextResponse } from "next/server";
import { issueOtpForEmail } from "@/lib/otp";

export async function POST(request: Request) {
  try {
    const { email } = await request.json();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      return NextResponse.json({ error: "Invalid email address" }, { status: 400 });
    }

    const result = await issueOtpForEmail(email.trim(), true);
    if (!result.ok) {
      return NextResponse.json(
        { error: `Please wait ${result.retryAfter}s before requesting another code` },
        { status: 429 }
      );
    }

    return NextResponse.json({
      success: true,
      message: "OTP sent to your email",
    });
  } catch (error) {
    console.error("Error sending OTP:", error);
    return NextResponse.json({ error: "Failed to send OTP" }, { status: 500 });
  }
}
