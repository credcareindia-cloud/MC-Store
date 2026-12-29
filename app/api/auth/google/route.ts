import { NextResponse } from "next/server"

export async function POST(_request: Request) {
  return NextResponse.json(
    { error: "Service temporarily unavailable" },
    { status: 503, headers: { "Cache-Control": "no-store" } }
  )
}
