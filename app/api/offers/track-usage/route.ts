import { NextResponse } from "next/server"

// Coupon and offer usage is now recorded by the server during order creation.
// This endpoint no longer records anything.
function retired() {
  return NextResponse.json(
    { error: "This endpoint is no longer available" },
    { status: 410 }
  )
}

export async function POST() {
  return retired()
}

export async function GET() {
  return retired()
}
