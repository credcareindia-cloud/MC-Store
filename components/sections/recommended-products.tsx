"use client"

import { useEffect, useState } from "react"
import { useRouter } from "next/navigation"
import { useCurrency } from "@/lib/contexts/currency-context"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { ArrowRight, ChevronRight } from "lucide-react"
import Image from "next/image"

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

interface Product {
  id: number
  name: string
  description: string
  image_urls: string[]
  category_id: number
  category_name: string
  is_available: boolean
  is_featured: boolean
  is_new: boolean
  brand?: string
  model?: string
  shop_category: string
  variants: Variant[]
}

interface RecommendedProductsProps {
  currentProductId: number
  categoryId: number
}

export default function RecommendedProducts({ 
  currentProductId, 
  categoryId, 
}: RecommendedProductsProps) {
  const [recommendedProducts, setRecommendedProducts] = useState<Product[]>([])
  const [loading, setLoading] = useState(true)
  const { selectedCurrency, getCurrencySymbol } = useCurrency()
  const router = useRouter()

  useEffect(() => {
    const fetchRecommendedProducts = async () => {
      try {
        setLoading(true)
        
        const response = await fetch(`/api/products/recommended?categoryId=${categoryId}&excludeId=${currentProductId}&limit=8`)
        
        if (response.ok) {
          const data = await response.json()
          setRecommendedProducts(data.products || [])
        }
      } catch (error) {
        console.error('Error fetching recommended products:', error)
      } finally {
        setLoading(false)
      }
    }

    fetchRecommendedProducts()
  }, [currentProductId, categoryId])

  const getProductPrice = (product: Product) => {
    if (!product.variants || product.variants.length === 0) {
      return { price: 0, originalPrice: 0, hasDiscount: false }
    }

    const variant = product.variants[0]
    const isAED = selectedCurrency === 'AED'
    const isAvailable = isAED ? variant.available_aed : variant.available_inr
    
    if (!isAvailable) {
      return { price: 0, originalPrice: 0, hasDiscount: false }
    }

    const price = isAED ? variant.price_aed : variant.price_inr
    const discount = isAED ? (variant.discount_aed || 0) : (variant.discount_inr || 0)
    const finalPrice = discount > 0 ? discount : price
    const hasDiscount = discount > 0 && discount < price

    return {
      price: finalPrice,
      originalPrice: hasDiscount ? price : 0,
      hasDiscount
    }
  }

  const handleProductClick = (productId: number) => {
    router.push(`/product/${productId}`)
  }

  if (loading) {
    return (
      <div className="py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="mb-8">
            <div className="h-6 w-48 bg-gray-200 rounded-lg animate-pulse" />
            <div className="h-4 w-64 bg-gray-100 rounded-lg animate-pulse mt-2" />
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3 sm:gap-4">
            {[...Array(5)].map((_, index) => (
              <div key={index} className="animate-pulse">
                <div className="bg-gray-100 aspect-square rounded-2xl mb-3" />
                <div className="h-3 bg-gray-100 rounded-full mb-2 w-3/4" />
                <div className="h-4 bg-gray-200 rounded-full w-1/2" />
              </div>
            ))}
          </div>
        </div>
      </div>
    )
  }

  if (recommendedProducts.length === 0) {
    return null
  }

  const ProductCard = ({ product, compact = false }: { product: Product; compact?: boolean }) => {
    const { price, originalPrice, hasDiscount } = getProductPrice(product)
    const currencySymbol = getCurrencySymbol(selectedCurrency)
    const discountPercent = hasDiscount ? Math.round(((originalPrice - price) / originalPrice) * 100) : 0

    return (
      <div
        className="group h-full cursor-pointer overflow-hidden rounded-xl border-2 border-mc-line bg-white transition-[border-color,box-shadow,transform] duration-200 active:scale-[0.985] md:hover:-translate-y-1 md:hover:border-mc-red md:hover:shadow-[0_16px_30px_-14px_rgba(229,9,20,.5)]"
        onClick={() => handleProductClick(product.id)}
      >
        <div className="relative aspect-square overflow-hidden bg-mc-soft">
          <Image
            src={product.image_urls?.[0] || "/placeholder.svg"}
            alt={product.name}
            fill
            className="object-contain p-4 transition-transform duration-300 md:group-hover:scale-105"
          />


          {/* Top-left badges */}
          <div className="absolute top-0 left-0 flex flex-col items-start gap-1.5">
            {hasDiscount && (
              <span className="bg-mc-red text-white text-xs font-black px-2.5 py-1 rounded-br-lg">
                -{discountPercent}%
              </span>
            )}
            {product.is_new && (
              <span className="ml-2 bg-mc-black text-white text-[11px] font-black uppercase px-2 py-0.5 rounded-md">
                New
              </span>
            )}
          </div>

          {/* Quick view pill on hover (desktop) */}
          <div className="absolute bottom-3 left-1/2 hidden -translate-x-1/2 translate-y-2 opacity-0 transition-[opacity,transform] duration-200 md:block md:group-hover:translate-y-0 md:group-hover:opacity-100">
            <span className="bg-mc-black text-white text-xs font-bold uppercase tracking-wide px-4 py-2 rounded-md whitespace-nowrap">
              Quick View
            </span>
          </div>
        </div>

        {/* Product info */}
        <div className={compact ? "p-2.5" : "p-3"}>
          {product.brand && (
            <p className="text-[11px] sm:text-xs font-extrabold text-mc-red uppercase tracking-[0.12em] mb-0.5 truncate">
              {product.brand}
            </p>
          )}
          <h3 className={`font-bold text-mc-black line-clamp-2 leading-snug ${compact ? "text-[13px]" : "text-sm"}`}>
            {product.name}
          </h3>
          <div className="flex flex-wrap items-baseline gap-2 mt-2">
            {price > 0 ? (
              <>
                <span className={`rounded-md bg-mc-yellow px-2 py-0.5 font-black text-mc-black ${compact ? "text-sm" : "text-base"}`}>
                  {currencySymbol}{price.toLocaleString()}
                </span>
                {hasDiscount && (
                  <span className="text-xs text-zinc-500 line-through">
                    {currencySymbol}{originalPrice.toLocaleString()}
                  </span>
                )}
              </>
            ) : (
              <span className="text-xs font-semibold text-zinc-500">Unavailable</span>
            )}
          </div>
        </div>
      </div>
    )
  }

  return (
    <div className="bg-mc-soft py-10 sm:py-14">
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
        {/* Section header */}
        <div className="flex items-end justify-between mb-6 sm:mb-8">
          <div>
            <h2 className="font-display text-2xl sm:text-3xl text-mc-black uppercase leading-none">
              You Might Also Like
            </h2>
            <p className="text-sm text-zinc-600 mt-2 hidden sm:block">
              Similar products picked for you
            </p>
          </div>
          <button
            onClick={() => router.push(`/products?category=${categoryId}`)}
            className="min-h-11 text-[13px] sm:text-sm font-extrabold uppercase tracking-wide text-mc-red-dark flex items-center gap-1 group/btn shrink-0"
          >
            View all
            <ChevronRight className="w-4 h-4 transition-transform group-hover/btn:translate-x-0.5" />
          </button>
        </div>

        {/* Desktop grid */}
        <div className="hidden sm:grid sm:grid-cols-3 lg:grid-cols-5 gap-5">
          {recommendedProducts.slice(0, 5).map((product) => (
            <ProductCard key={product.id} product={product} />
          ))}
        </div>

        {/* Mobile horizontal scroll */}
        <div className="sm:hidden -mx-4 px-4">
          <div tabIndex={0} role="region" aria-label="Recommended products" className="flex gap-3 overflow-x-auto pb-4 scrollbar-hide snap-x snap-mandatory focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mc-yellow rounded-lg">
            {recommendedProducts.slice(0, 6).map((product) => (
              <div 
                key={product.id}
                className="flex-none w-[42%] snap-start"
              >
                <ProductCard product={product} compact />
              </div>
            ))}
            {/* "See more" card */}
            <div
              className="flex-none w-[42%] snap-start cursor-pointer group"
              onClick={() => router.push(`/products?category=${categoryId}`)}
            >
              <div className="aspect-square rounded-xl bg-mc-black flex flex-col items-center justify-center gap-2 active:scale-[0.97] transition-transform">
                <div className="w-11 h-11 rounded-full bg-mc-red flex items-center justify-center">
                  <ArrowRight className="w-5 h-5 text-white" />
                </div>
                <span className="text-xs font-extrabold uppercase tracking-wide text-white">See more</span>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
