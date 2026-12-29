/**
 * GET /api/products/search
 * Rewritten search API using server-side product-service.
 * Reads from ERP products where own_ecom_status = 'active'.
 */
import { NextResponse } from "next/server"
import { searchProducts } from "@/lib/services/product-service"
import { toPublicProduct } from "@/lib/serializers/public-product"

export const dynamic = "force-dynamic"

export async function GET(request: Request) {
  try {
    const { searchParams } = new URL(request.url)
    const query = searchParams.get("q")?.trim()
    const categoryParam = searchParams.get("category")
    const limit = Math.min(50, Math.max(1, parseInt(searchParams.get("limit") ?? "24", 10)))
    const trending = searchParams.get("trending") === "true"

    if (!query || query.length < 2) {
      return NextResponse.json({
        items: [],
        total: 0,
        query: query || "",
        suggestions: [],
      })
    }

    const categoryId = categoryParam && !isNaN(Number(categoryParam)) ? Number(categoryParam) : null

    const result = await searchProducts(query, {
      categoryId,
      limit,
      trending,
    })

    const suggestionsSet = new Set<string>()
    result.items.forEach((item) => {
      if (item.category_name && item.category_name !== "General" && item.category_name !== "Common") {
        suggestionsSet.add(item.category_name)
      }
      if (item.brand) {
        suggestionsSet.add(item.brand)
      }
    })
    const suggestions = Array.from(suggestionsSet).slice(0, 5)

    return NextResponse.json({
      items: result.items.map((item) => toPublicProduct(item as unknown as Record<string, unknown>)),
      total: result.total,
      query: result.query,
      suggestions,
    })
  } catch (error) {
    console.error("[/api/products/search] Error:", error)
    return NextResponse.json(
      {
        error: "Search failed",
        details: error instanceof Error ? error.message : String(error),
        items: [],
        total: 0,
        query: "",
        suggestions: [],
      },
      { status: 500 }
    )
  }
}