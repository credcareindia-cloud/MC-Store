"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { useCurrency } from "@/lib/contexts/currency-context"
import { Button } from "@/components/ui/button"
import { RefreshCw, ChevronRight, PackageCheck } from "lucide-react"
import Image from "next/image"
import { motion } from "framer-motion"

interface Variant {
  id: number
  name: string
  price_aed: number
  price_inr: number
  discount_aed?: number
  discount_inr?: number
  available_aed: boolean
  available_inr: boolean
  stock_quantity: number
}

interface TrendingProduct {
  id: number
  name: string
  slug: string
  price: number
  price_aed?: number | null
  price_inr?: number | null
  image?: string | null
  image_url?: string | null
  image_urls?: string[]
  stock: number
  stock_quantity?: number
  category: string
  category_name?: string
  brand?: string
  is_available?: boolean
  variants?: Variant[]
}

interface TrendingProductsProps {
  limit?: number
  title?: string
  subtitle?: string
}

function ProductCardSkeleton() {
  return (
    <div className="animate-pulse overflow-hidden rounded-xl border-2 border-mc-line bg-white">
      <div className="aspect-square bg-zinc-100" />
      <div className="space-y-2 p-3">
        <div className="h-3 w-3/4 rounded bg-zinc-100" />
        <div className="h-4 w-1/2 rounded bg-zinc-100" />
        <div className="h-3 w-1/3 rounded bg-zinc-100" />
      </div>
    </div>
  )
}

export default function TrendingProducts({
  limit = 8,
  title = "Trending Products",
  subtitle = "Popular products customers buy",
}: TrendingProductsProps) {
  const [products, setProducts] = useState<TrendingProduct[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const { selectedCurrency, formatPriceWithSmallDecimals } = useCurrency()
  const router = useRouter()

  const fetchTrendingProducts = async () => {
    try {
      setLoading(true)
      setError(null)
      // Add cache buster and no-store to ensure we never get stale trending products
      const timestamp = new Date().getTime()
      const res = await fetch(`/api/store/trending-products?limit=${limit}&_t=${timestamp}`, {
        cache: "no-store",
        headers: {
          "Pragma": "no-cache",
          "Cache-Control": "no-cache"
        }
      })
      if (!res.ok) {
        throw new Error(`Failed to fetch trending products (HTTP ${res.status})`)
      }
      const data = await res.json()
      setProducts(data.products || [])
    } catch (err) {
      console.error("[TrendingProducts] Fetch error:", err)
      setError(err instanceof Error ? err.message : "Failed to load trending products")
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    fetchTrendingProducts()
  }, [limit])

  const handleProductClick = (product: TrendingProduct) => {
    router.push(`/product/${product.id}`)
  }

  const getPriceInfo = (product: TrendingProduct) => {
    const isAED = selectedCurrency === "AED"
    const variant = product.variants?.[0]

    let price = isAED ? (product.price_aed ?? product.price / 22.5) : (product.price_inr ?? product.price)
    if (variant) {
      const isAvailable = isAED ? variant.available_aed : variant.available_inr
      if (isAvailable) {
        price = isAED ? variant.price_aed : variant.price_inr
      }
    }

    return { price }
  }

  const renderProductCard = (product: TrendingProduct, i: number) => {
    const { price } = getPriceInfo(product)
    const stockQty = product.stock_quantity ?? product.stock ?? 0
    const mainImage = product.image || product.image_url || product.image_urls?.[0] || "/placeholder.svg"
    const categoryName = product.category || product.category_name || "Parts"

    return (
      <motion.article
        key={product.id}
        onClick={() => handleProductClick(product)}
        onKeyDown={(e) => { if (e.key === "Enter") handleProductClick(product) }}
        tabIndex={0}
        role="link"
        aria-label={product.name}
        initial={{ opacity: 0, y: 16 }}
        whileInView={{ opacity: 1, y: 0 }}
        viewport={{ once: true, amount: 0.15 }}
        transition={{ duration: 0.42, ease: [0.2, 0.8, 0.2, 1], delay: Math.min(i, 7) * 0.05 }}
        className="group flex h-full cursor-pointer flex-col overflow-hidden rounded-xl border-2 border-mc-line bg-white transition-[border-color,box-shadow,transform] duration-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mc-yellow active:scale-[0.985] md:hover:-translate-y-1 md:hover:border-mc-red md:hover:shadow-[0_16px_30px_-14px_rgba(229,9,20,.5)]"
      >
        <div className="relative aspect-square overflow-hidden bg-mc-soft">
          <Image
            src={mainImage}
            alt={product.name}
            fill
            sizes="(max-width: 640px) 50vw, (max-width: 1024px) 33vw, 25vw"
            className="object-contain p-2 transition-transform duration-300 md:group-hover:scale-105 sm:p-3 md:p-4"
          />
        </div>

        <div className="flex flex-1 flex-col p-2.5 sm:p-3 md:p-4">
          <p className="mb-1 truncate text-[11px] font-extrabold uppercase tracking-[0.12em] text-mc-red">
            {categoryName}
          </p>

          <h3 className="mb-2 line-clamp-2 text-[13px] font-bold leading-snug text-mc-black sm:text-sm md:mb-3 md:text-[15px]">
            {product.name}
          </h3>

          <div className="mt-auto space-y-0.5">
            <div className="inline-flex rounded-md bg-mc-yellow px-2 py-1 text-sm font-black text-mc-black md:text-base">
              {formatPriceWithSmallDecimals(
                selectedCurrency === "AED" ? price : undefined,
                selectedCurrency === "INR" ? price : undefined,
                selectedCurrency,
                true,
                "#18181b"
              )}
            </div>
            <p className="pt-1 text-[11px] font-semibold md:text-xs">
              {stockQty > 0 ? <span className="text-green-700">● In stock</span> : <span className="text-mc-red">Out of stock</span>}
            </p>
          </div>
        </div>
      </motion.article>
    )
  }

  return (
    <section className="py-8 sm:py-12 lg:py-16">
      <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-10">
        {/* Section header */}
        <div className="mb-5 flex items-start justify-between gap-4 sm:mb-8 sm:items-end">
          <div className="min-w-0">
            <p className="mb-1.5 flex items-center gap-2 text-[11px] font-extrabold uppercase tracking-[0.18em] text-mc-red before:h-0.5 before:w-6 before:bg-mc-red sm:text-xs">
              Featured
            </p>
            <h2 className="font-display text-2xl uppercase leading-none text-mc-black sm:text-3xl lg:text-4xl">
              {title}
            </h2>
            <p className="mt-1 hidden text-sm text-zinc-500 sm:block lg:text-base">
              {subtitle}
            </p>
          </div>

          <button
            type="button"
            onClick={() => router.push("/products/trending")}
            className="flex min-h-11 shrink-0 items-center gap-0.5 text-[13px] font-extrabold uppercase tracking-wide text-mc-red transition-transform hover:translate-x-0.5 sm:text-sm"
          >
            View all
            <ChevronRight className="h-4 w-4" />
          </button>
        </div>

        {/* Loading */}
        {loading && (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-4 md:gap-5 lg:grid-cols-4 lg:gap-6">
            {[...Array(limit)].map((_, i) => (
              <ProductCardSkeleton key={i} />
            ))}
          </div>
        )}

        {/* Error */}
        {!loading && error && (
          <div className="mx-auto my-4 max-w-md rounded-2xl border border-rose-200 bg-rose-50 p-6 text-center">
            <p className="mb-3 text-sm font-medium text-rose-800">{error}</p>
            <Button
              onClick={fetchTrendingProducts}
              variant="outline"
              size="sm"
              className="border-rose-300 text-rose-800 hover:bg-rose-100"
            >
              <RefreshCw className="mr-2 h-4 w-4" />
              Try Again
            </Button>
          </div>
        )}

        {/* Empty */}
        {!loading && !error && products.length === 0 && (
          <div className="mx-auto my-4 max-w-md rounded-2xl border border-dashed border-zinc-200 bg-zinc-50 p-8 text-center">
            <PackageCheck className="mx-auto mb-2 h-10 w-10 text-zinc-400" />
            <p className="text-sm font-semibold text-zinc-700">No trending products found</p>
            <p className="mt-1 text-xs text-zinc-500">Check back later for updated top sales items.</p>
          </div>
        )}

        {/* Products */}
        {!loading && !error && products.length > 0 && (
          <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 sm:gap-4 md:gap-5 lg:grid-cols-4 lg:gap-6">
            {products.map((product, i) => renderProductCard(product, i))}
          </div>
        )}
      </div>
    </section>
  )
}
