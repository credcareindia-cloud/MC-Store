import { NextResponse } from "next/server"
import { query } from "@/lib/db"

export const dynamic = "force-dynamic"

export interface EcommerceBanner {
  id: number
  name: string
  description: string | null
  website: string | null
  images: string[]
  label: string | null
  ctaText: string | null
  highlight: string | null
}

type Row = Record<string, unknown>

function asRecord(value: unknown): Row {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Row) : {}
}

function text(value: unknown): string | null {
  if (typeof value === "string") return value
  if (typeof value === "number" && Number.isFinite(value)) return String(value)
  return null
}

function firstText(...values: unknown[]): string | null {
  for (const value of values) {
    if (typeof value === "string" && value) return value
    if (typeof value === "number" && Number.isFinite(value) && value !== 0) return String(value)
  }
  return null
}

export async function GET() {
  try {
    const rows = await query<any>(
      `SELECT id, name, notes, website, metadata
       FROM master_data
       WHERE category = 'ecommerce_banner' AND (is_active = true OR is_active IS NULL)
       ORDER BY sort_order ASC, id ASC;`
    )

    const banners: EcommerceBanner[] = rows.map((row) => {
      let parsedMetadata = row.metadata
      if (typeof parsedMetadata === "string") {
        try {
          parsedMetadata = JSON.parse(parsedMetadata)
        } catch {
          parsedMetadata = {}
        }
      }
      const data = asRecord(parsedMetadata)

      let images: string[] = []
      if (Array.isArray(data.images) && data.images.length > 0) {
        for (const image of data.images) {
          let url: string | null = null
          if (typeof image === "string") {
            url = image || null
          } else if (image && typeof image === "object") {
            const item = asRecord(image)
            url = [item.url, item.imageUrl, item.src].find(
              (candidate): candidate is string => typeof candidate === "string" && candidate.length > 0,
            ) ?? null
          }
          if (url) images.push(url)
        }
      }
      if (images.length === 0 && typeof data.imageUrl === "string" && data.imageUrl) {
        images = [data.imageUrl]
      }

      return {
        id: row.id,
        name: text(row.name) ?? "",
        // The banner editor stores the displayed slide description in this column.
        description: text(row.notes),
        website: typeof row.website === "string" ? row.website : null,
        images,
        label: firstText(data.badgeText, data.subtitle),
        ctaText: firstText(data.ctaText),
        highlight: Array.isArray(data.highlights) ? firstText(data.highlights[0]) : null,
      }
    })

    return NextResponse.json(banners, {
      headers: { "Cache-Control": "public, max-age=0, s-maxage=60" },
    })
  } catch (error) {
    console.error("Error fetching ecommerce banners from master_data:", error)
    return NextResponse.json(
      { error: "Failed to fetch ecommerce banners", details: error instanceof Error ? error.message : String(error) },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    )
  }
}
