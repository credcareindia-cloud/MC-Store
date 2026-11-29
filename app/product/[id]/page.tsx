"use client"

import { useEffect, useState, useRef } from "react"
import { useParams, useRouter } from "next/navigation"
import { useDispatch, useSelector } from "react-redux"
import type { AppDispatch, RootState } from "@/lib/store"
import { addToCart } from "@/lib/store/slices/orderSlice"
import { addToWishlistAPI, removeFromWishlistAPI } from '@/lib/store/slices/wishlistSlice'
import { useCurrency } from "@/lib/contexts/currency-context"
import { useAuth } from "@/lib/contexts/auth-context"
import { Button } from "@/components/ui/button"
import { useLoginModal } from '@/lib/stores/useLoginModal'
import { Badge } from "@/components/ui/badge"
import { ArrowLeft, ShoppingCart, Heart, Share2, AlertCircle, Plus, Minus, Truck, Shield, Zap, ChevronLeft, ChevronRight, Sparkles, Verified, Check, Package, Info, Star, MessageCircle, Play } from "lucide-react"
import Image from "next/image"
import Navbar from "@/components/ui/navbar"
import Footer from "@/components/ui/footer"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Alert, AlertDescription } from "@/components/ui/alert"
import toast from 'react-hot-toast'
import LoginModal from "@/components/auth/login-modal"
import RecommendedProducts from "@/components/sections/recommended-products"
import { Metadata } from 'next'
import { handleWhatsAppProductRequest } from "@/lib/whatsapp-request"

interface Variant {
  id: number
  name: string
  price_aed: number
  price_inr: number
  discount_aed: number
  discount_inr: number
  available_aed: boolean
  available_inr: boolean
  stock_quantity: number
  image_url?: string | null
  image_urls?: string[]
}

interface Product {
  id: number
  name: string
  description: string
  price: number
  price_aed?: number | null
  price_inr?: number | null
  default_currency: 'AED' | 'INR'
  image_urls: string[]
  video_url?: string | null
  category_id: number
  category_name: string
  is_available: boolean
  is_featured: boolean
  is_new: boolean
  features: string[]
  specifications_text: string
  warranty_months: number
  brand?: string
  model?: string
  condition_type?: 'master' | 'first-copy' | 'second-copy' | 'hot' | 'sale' | 'none'
  shop_category: string
  storage_capacity?: string
  color?: string
  stock_quantity: number
  sku?: string
  variants: Variant[]
  avg_rating?: number
  total_reviews?: number
}


export default function ProductPage() {
  const { user, isAuthenticated } = useAuth()
  const params = useParams()
  const router = useRouter()
  const dispatch = useDispatch<AppDispatch>()
  const { selectedCurrency, formatPriceWithSmallDecimals, getCurrencySymbol } = useCurrency()
  const wishlistItems = useSelector((state: RootState) => state.wishlist.items)

  const [product, setProduct] = useState<Product | null>(null)
  const { openModal } = useLoginModal()
  const [loading, setLoading] = useState(true)
  const [quantity, setQuantity] = useState(1)
  const [selectedImageIndex, setSelectedImageIndex] = useState(0)
  const [selectedVariant, setSelectedVariant] = useState<Variant | null>(null)

  const [reviews, setReviews] = useState<any[]>([])
  const [reviewsPage, setReviewsPage] = useState(1)
  const [totalReviewsPages, setTotalReviewsPages] = useState(1)
  const [reviewsLoading, setReviewsLoading] = useState(false)

  const fetchReviews = async (pageNum: number) => {
    try {
      setReviewsLoading(true)
      const res = await fetch(`/api/reviews?productId=${params.id}&page=${pageNum}&limit=5`)
      if (res.ok) {
        const data = await res.json()
        setReviews(data.reviews || [])
        setTotalReviewsPages(data.totalPages || 1)
      }
    } catch (err) {
      console.error("Error fetching reviews:", err)
    } finally {
      setReviewsLoading(false)
    }
  }

  useEffect(() => {
    if (product) {
      fetchReviews(reviewsPage)
    }
  }, [params.id, reviewsPage, product])

  const isInWishlist = (productId: number) => {
    return wishlistItems.some(item => item.id === productId)
  }

  const hasSelectedCurrencyPrice = (variant: Variant | null) => {
    if (!variant) return false
    return selectedCurrency === 'AED' ? variant.available_aed : variant.available_inr
  }

  const isVariantAvailable = (variant: Variant) => {
    return hasSelectedCurrencyPrice(variant) && variant.stock_quantity > 0
  }

  const getStockMessage = (variant: Variant) => {
    if (variant.stock_quantity === 0) {
      return 'Out of Stock'
    } else if (!hasSelectedCurrencyPrice(variant)) {
      return "Not available in INR"
    } else if (variant.stock_quantity <= 5) {
      return `Only ${variant.stock_quantity} left`
    } else {
      return `${variant.stock_quantity} in stock`
    }
  }

  const handleToggleWishlist = async (product: Product) => {
    if (!isAuthenticated) {
      openModal()
      return
    }
    try {
      if (isInWishlist(product.id)) {
        await dispatch(removeFromWishlistAPI(product.id)).unwrap()
        toast.success('Removed from wishlist')
      } else {
        const wishlistItem = {
          id: product.id,
          name: product.name,
          price: product.price,
          price_aed: (selectedVariant?.discount_aed || selectedVariant?.price_aed || product.price_aed) ?? undefined,
          price_inr: (selectedVariant?.discount_inr || selectedVariant?.price_inr || product.price_inr) ?? undefined,
          default_currency: product.default_currency,
          image_url: product.image_urls?.[0] || '',
          image_urls: product.image_urls || [],
          category_id: product.category_id,
          category_name: product.category_name,
          description: product.description,
          brand: product.brand,
          is_available: product.is_available,
          shop_category: product.shop_category,
          features: product.features,
          variants: product.variants,
          condition_type: product.condition_type,
          selectedVariant: selectedVariant
        }
        await dispatch(addToWishlistAPI(wishlistItem)).unwrap()
        toast.success('Added to wishlist')
      }
    } catch (error) {
      console.error('Wishlist operation failed:', error)
      toast.error('Failed to update wishlist')
    }
  }

  useEffect(() => {
    fetchProduct()
  }, [params.id])

  const fetchProduct = async () => {
    try {
      const response = await fetch(`/api/products/${params.id}`)
      if (response.ok) {
        const resData = await response.json()
        const data = resData.product || resData
        setProduct(data)
        const defaultVariant = data.variants?.find((v: Variant) =>
          selectedCurrency === 'AED' ? v.available_aed : v.available_inr
        ) || data.variants?.[0]
        setSelectedVariant(defaultVariant || null)
      } else {
        console.error("Product not found")
        router.push('/not-found')
      }
    } catch (error) {
      console.error("Error fetching product:", error)
      toast.error('Failed to load product')
      setTimeout(() => {
        router.push('/')
      }, 2000)
    } finally {
      setLoading(false)
    }
  }

  const handleAddToCart = () => {
    if (!isAuthenticated) {
      openModal()
      return
    }
    const maxStock = selectedVariant?.stock_quantity ?? product?.stock_quantity ?? 0
    if (maxStock <= 0) {
      toast.error('This variant is currently out of stock')
      return
    }
    if (quantity > maxStock) {
      toast.error(`Cannot order more than available stock (${maxStock})`)
      return
    }

    if (product && selectedVariant && hasSelectedCurrencyPrice(selectedVariant)) {
      dispatch(addToCart({
        menuItem: product,
        quantity,
        selectedCurrency,
        userId: user?.id,
        variant_id: selectedVariant.id,
        selected_variant: selectedVariant
      }))
      toast.success('Added to cart')
    } else if (!hasSelectedCurrencyPrice(selectedVariant)) {
      toast.error("This product is not available in INR")
    } else {
      toast.error('Unable to add to cart. Please try again.')
    }
  }

  const handleBuyNow = () => {
    const maxStock = selectedVariant?.stock_quantity ?? product?.stock_quantity ?? 0
    if (maxStock <= 0) {
      toast.error('This variant is currently out of stock')
      return
    }
    if (quantity > maxStock) {
      toast.error(`Cannot order more than available stock (${maxStock})`)
      return
    }

    if (product && selectedVariant && hasSelectedCurrencyPrice(selectedVariant)) {
      dispatch(addToCart({
        menuItem: product,
        quantity,
        selectedCurrency,
        userId: user?.id,
        variant_id: selectedVariant.id,
        selected_variant: selectedVariant
      }))
      router.push('/order')
    } else if (!hasSelectedCurrencyPrice(selectedVariant)) {
      toast.error("This product is not available in INR")
    } else {
      toast.error('Unable to process order. Please try again.')
    }
  }

  const getVariantDisplayName = (v: Variant) => {
    const parts = []
    if (v.name && v.name.toLowerCase() !== 'default' && v.name.toLowerCase() !== 'default variant') {
      parts.push(v.name)
    }
    if ((v as any).color) parts.push((v as any).color)
    if ((v as any).size) parts.push((v as any).size)
    
    if (parts.length === 0) {
      return v.name || `Variant ${v.id}`
    }
    return parts.join(' / ')
  }

  const getProductImageUrls = () => {
    if (!product) return []
    if (selectedVariant && selectedVariant.image_urls && selectedVariant.image_urls.length > 0) {
      return selectedVariant.image_urls
    }
    if (selectedVariant && selectedVariant.image_url) {
      const variantImg = selectedVariant.image_url
      const otherImgs = product.image_urls.filter(img => img !== variantImg)
      return [variantImg, ...otherImgs]
    }
    return product.image_urls || []
  }

  const productImages = getProductImageUrls()

  const mediaItems: { type: 'image' | 'video'; url: string }[] = [
    ...productImages.map((url) => ({ type: 'image' as const, url })),
    ...(product?.video_url ? [{ type: 'video' as const, url: product.video_url }] : []),
  ]

  const currentMedia = mediaItems[selectedImageIndex] || mediaItems[0]

  const handlePrevImage = () => {
    if (mediaItems.length <= 1) return
    setSelectedImageIndex((prev) => (prev === 0 ? mediaItems.length - 1 : prev - 1))
  }

  const handleNextImage = () => {
    if (mediaItems.length <= 1) return
    setSelectedImageIndex((prev) => (prev === mediaItems.length - 1 ? 0 : prev + 1))
  }

  // Desktop hover zoom (mouse only — touch devices keep swipe). Origin follows the pointer.
  const [isZoomed, setIsZoomed] = useState(false)
  const zoomLayerRef = useRef<HTMLDivElement>(null)
  const handleZoomMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || !zoomLayerRef.current) return
    const r = e.currentTarget.getBoundingClientRect()
    zoomLayerRef.current.style.transformOrigin = `${((e.clientX - r.left) / r.width) * 100}% ${((e.clientY - r.top) / r.height) * 100}%`
  }

  // Swipe handling for mobile & tablet
  const touchStartXRef = useRef<number | null>(null)
  const touchStartYRef = useRef<number | null>(null)

  const handleTouchStart = (e: React.TouchEvent<HTMLDivElement>) => {
    touchStartXRef.current = e.touches[0].clientX
    touchStartYRef.current = e.touches[0].clientY
  }

  const handleTouchEnd = (e: React.TouchEvent<HTMLDivElement>) => {
    if (touchStartXRef.current === null || touchStartYRef.current === null) return
    const diffX = touchStartXRef.current - e.changedTouches[0].clientX
    const diffY = touchStartYRef.current - e.changedTouches[0].clientY

    // Detect horizontal swipe if deltaX is dominant and exceeds 40px threshold
    if (Math.abs(diffX) > Math.abs(diffY) && Math.abs(diffX) > 40) {
      if (diffX > 0) {
        handleNextImage()
      } else {
        handlePrevImage()
      }
    }
    touchStartXRef.current = null
    touchStartYRef.current = null
  }

  // Keyboard arrow keys navigation (Desktop / Laptops)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      const activeTag = (document.activeElement as HTMLElement)?.tagName
      if (['INPUT', 'TEXTAREA'].includes(activeTag)) return
      if (e.key === 'ArrowLeft') {
        handlePrevImage()
      } else if (e.key === 'ArrowRight') {
        handleNextImage()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [mediaItems.length])

  const handleVariantChange = (variant: Variant) => {
    setSelectedVariant(variant)
    setIsZoomed(false)
    setSelectedImageIndex(0)
    setQuantity(1)
    if (variant.stock_quantity === 0) {
      toast.error('This variant is out of stock')
    } else if (variant.stock_quantity <= 5) {
      toast(`Only ${variant.stock_quantity} items left in stock!`, { icon: '⚠️' })
    }
  }

  if (loading) {
    return (
      <div className="min-h-screen bg-mc-soft">
        <Navbar />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8" aria-busy="true">
          <div className="animate-pulse">
            <div className="h-4 w-40 bg-gray-100 rounded-full mb-8" />
            <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-12">
              <div className="lg:col-span-7 space-y-3">
                <div className="bg-gray-50 aspect-square rounded-2xl" />
                <div className="grid grid-cols-4 gap-2">
                  {[...Array(4)].map((_, i) => (
                    <div key={i} className="bg-gray-50 aspect-square rounded-xl" />
                  ))}
                </div>
              </div>
              <div className="lg:col-span-5 space-y-6">
                <div className="h-8 w-3/4 bg-gray-100 rounded-lg" />
                <div className="h-5 w-1/3 bg-gray-50 rounded-lg" />
                <div className="h-12 w-1/2 bg-gray-100 rounded-lg" />
                <div className="h-px bg-gray-100" />
                <div className="space-y-3">
                  {[...Array(3)].map((_, i) => (
                    <div key={i} className="h-4 bg-gray-50 rounded-lg" />
                  ))}
                </div>
              </div>
            </div>
          </div>
        </div>
        <Footer />
      </div>
    )
  }

  if (!product) {
    return (
      <div className="min-h-screen bg-white">
        <Navbar />
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-20 text-center">
          <div className="w-20 h-20 bg-gray-100 rounded-full flex items-center justify-center mx-auto mb-6">
            <Package className="w-10 h-10 text-gray-400" />
          </div>
          <h2 className="text-2xl font-bold text-gray-900 mb-2">Product Not Found</h2>
          <p className="text-gray-500 mb-8">The product you're looking for doesn't exist or has been removed.</p>
          <Button
            onClick={() => router.back()}
            className="bg-zinc-900 hover:bg-zinc-800 text-white rounded-full px-8"
            aria-label="Go back"
          >
            <ArrowLeft className="w-4 h-4 mr-2" />
            Go Back
          </Button>
        </div>
        <Footer />
      </div>
    )
  }

  const currencyAvailable = selectedVariant ? hasSelectedCurrencyPrice(selectedVariant) : false

  const conditionLabels: Record<string, string> = {
    master: "Master",
    "first-copy": "1st Copy",
    "second-copy": "2nd Copy",
    hot: "Hot",
    sale: "Sale",
    none: ""
  }

  const discountPercent = selectedVariant
    ? selectedCurrency === 'AED' && selectedVariant.price_aed && selectedVariant.discount_aed
      ? Math.round(((selectedVariant.price_aed - selectedVariant.discount_aed) / selectedVariant.price_aed) * 100)
      : selectedCurrency === 'INR' && selectedVariant.price_inr && selectedVariant.discount_inr
        ? Math.round(((selectedVariant.price_inr - selectedVariant.discount_inr) / selectedVariant.price_inr) * 100)
        : 0
    : 0

  const stockQty = selectedVariant?.stock_quantity ?? 0

  const specEntries = [
    ...(product.brand ? [{ label: "Brand", value: product.brand }] : []),
    ...(product.model ? [{ label: "Model", value: product.model }] : []),
    ...(product.color ? [{ label: "Color", value: product.color }] : []),
    ...(product.storage_capacity ? [{ label: "Storage", value: product.storage_capacity }] : []),
    ...(product.condition_type && product.condition_type !== 'none' ? [{ label: "Condition", value: conditionLabels[product.condition_type] }] : []),
    ...(product.warranty_months && product.warranty_months !== 0
      ? [{ label: "Warranty", value: `${product.warranty_months} months` }]
      : []),
    { label: "Availability", value: selectedCurrency },
    { label: "Stock", value: stockQty > 0 ? `${stockQty} available` : "Out of stock" },
  ]

  return (
    <div className="min-h-screen bg-mc-soft relative pb-20 lg:pb-0">
      <Navbar />

      <div>
        {/* Breadcrumb */}
        <div className="bg-mc-soft">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
            <nav aria-label="Breadcrumb" className="flex items-center gap-1.5 py-1 text-[13px] text-zinc-600">
              <button onClick={() => router.push('/')} className="min-h-11 font-bold text-mc-black underline underline-offset-4 hover:text-mc-red transition-colors">Home</button>
              <ChevronRight className="w-3.5 h-3.5" />
              <button
                onClick={() => router.push(`/products?category=${product.category_id}`)}
                className="min-h-11 font-semibold hover:text-mc-red transition-colors"
              >
                {product.category_name}
              </button>
              <ChevronRight className="w-3.5 h-3.5" />
              <span className="text-zinc-700 truncate max-w-[180px] sm:max-w-xs">{product.name}</span>
            </nav>
          </div>
        </div>

        {/* Currency warning */}
        {!currencyAvailable && (
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 mt-4">
            <Alert className="border-amber-200 bg-amber-50 rounded-xl">
              <AlertCircle className="h-4 w-4 text-amber-600" />
              <AlertDescription className="text-amber-800">
                This product is not available in {selectedCurrency}. Please select another variant if listed.
              </AlertDescription>
            </Alert>
          </div>
        )}

        {/* Main product area */}
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 lg:py-10">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 lg:gap-14">

            {/* ─── Left: Images ─── */}
            <div className="lg:col-span-7">
              <div className="lg:sticky lg:top-24 space-y-3">
                {/* Main media container with swipe & arrow navigation */}
                <div
                  className={`relative bg-white rounded-2xl border-2 border-mc-line overflow-hidden aspect-square select-none group touch-pan-y ${currentMedia?.type !== 'video' ? 'lg:cursor-zoom-in' : ''}`}
                  onTouchStart={handleTouchStart}
                  onTouchEnd={handleTouchEnd}
                  onPointerEnter={(e) => { if (e.pointerType === 'mouse' && currentMedia?.type !== 'video') { handleZoomMove(e); setIsZoomed(true) } }}
                  onPointerMove={handleZoomMove}
                  onPointerLeave={() => setIsZoomed(false)}
                >
                  {currentMedia?.type === 'video' ? (
                    <div className="w-full h-full bg-black flex items-center justify-center">
                      <video
                        key={currentMedia.url}
                        src={currentMedia.url}
                        controls
                        playsInline
                        preload="metadata"
                        className="w-full h-full object-contain"
                      />
                    </div>
                  ) : (
                    <div
                      ref={zoomLayerRef}
                      key={currentMedia?.url}
                      className={`absolute inset-0 transition-transform duration-200 ease-out ${isZoomed ? 'lg:scale-[2.2]' : ''}`}
                    >
                      <Image
                        src={currentMedia?.url || `/placeholder.svg?height=600&width=600&query=${encodeURIComponent(product.name)}`}
                        alt={product.name || 'Product image'}
                        fill
                        sizes="(max-width: 768px) 100vw, (max-width: 1200px) 58vw, 660px"
                        className="object-contain p-6 sm:p-10"
                        priority
                      />
                    </div>
                  )}

                  {/* Left & Right Arrow Navigation (Desktop & Laptops click, hidden on mobile) */}
                  {mediaItems.length > 1 && (
                    <>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handlePrevImage()
                        }}
                        className="hidden sm:flex absolute left-4 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full bg-white text-mc-black shadow-md items-center justify-center transition-[opacity,background-color,transform] duration-200 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-mc-red hover:text-white active:scale-95"
                        aria-label="Previous media"
                      >
                        <ChevronLeft className="w-5 h-5" />
                      </button>

                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation()
                          handleNextImage()
                        }}
                        className="hidden sm:flex absolute right-4 top-1/2 -translate-y-1/2 z-20 w-11 h-11 rounded-full bg-white text-mc-black shadow-md items-center justify-center transition-[opacity,background-color,transform] duration-200 opacity-0 group-hover:opacity-100 focus-visible:opacity-100 hover:bg-mc-red hover:text-white active:scale-95"
                        aria-label="Next media"
                      >
                        <ChevronRight className="w-5 h-5" />
                      </button>
                    </>
                  )}

                  {/* Mobile Swipe Pagination Dots Indicator (hidden when video is active so controls remain unobstructed) */}
                  {mediaItems.length > 1 && currentMedia?.type !== 'video' && (
                    <div className="sm:hidden absolute bottom-3 left-1/2 -translate-x-1/2 z-20 flex items-center gap-1.5 pointer-events-none">
                      {mediaItems.map((_, i) => (
                        <span
                          key={i}
                          className={`h-1.5 rounded-full transition-all duration-300 ${
                            selectedImageIndex === i ? "w-5 bg-mc-black" : "w-1.5 bg-zinc-300"
                          }`}
                        />
                      ))}
                    </div>
                  )}

                  {/* Top-left badges (hidden during video playback) */}
                  {currentMedia?.type !== 'video' && (
                    <div className="absolute top-4 left-4 flex flex-col gap-2">
                      {product.is_new && (
                        <span className="bg-mc-black text-white text-xs font-black uppercase tracking-wide px-2.5 py-1 rounded-md">
                          New
                        </span>
                      )}
                      {product.condition_type && product.condition_type !== 'none' && (
                        <span className="bg-mc-red text-white text-xs font-black uppercase tracking-wide px-2.5 py-1 rounded-md">
                          {conditionLabels[product.condition_type]}
                        </span>
                      )}
                    </div>
                  )}

                  {/* Top-right actions (hidden during video playback) */}
                  {currentMedia?.type !== 'video' && (
                    <div className="absolute top-4 right-4 flex flex-col gap-2">
                      <button
                        onClick={(e) => { e.stopPropagation(); handleToggleWishlist(product) }}
                        className={`w-11 h-11 rounded-full flex items-center justify-center shadow-md transition-[color,transform] duration-150 active:scale-90 bg-white ${
                          isInWishlist(product.id) ? 'text-mc-red' : 'text-zinc-600 hover:text-mc-red'
                        }`}
                        aria-label={isInWishlist(product.id) ? 'Remove from wishlist' : 'Add to wishlist'}
                      >
                        <Heart className={`w-5 h-5 ${isInWishlist(product.id) ? 'fill-current' : ''}`} />
                      </button>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            className="w-11 h-11 rounded-full bg-white flex items-center justify-center shadow-md transition-colors text-zinc-600 hover:text-mc-red"
                            aria-label="Share product"
                          >
                            <Share2 className="w-5 h-5" />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent align="end" className="rounded-xl">
                          <DropdownMenuItem onClick={() => navigator.clipboard.writeText(window.location.href).then(() => toast.success('Link copied!')).catch(() => toast.error('Failed to copy'))}>
                            Copy Link
                          </DropdownMenuItem>
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>
                  )}

                  {/* Stock indicator (hidden during video playback) */}
                  {currentMedia?.type !== 'video' && stockQty > 0 && stockQty <= 5 && (
                    <div className="absolute bottom-4 left-4">
                      <span className="bg-mc-yellow text-mc-black text-xs font-black uppercase px-2.5 py-1 rounded-md">
                        Only {stockQty} left
                      </span>
                    </div>
                  )}
                </div>

                {/* Thumbnails */}
                {mediaItems.length > 1 && (
                  <div className="grid grid-cols-4 sm:grid-cols-6 gap-2">
                    {mediaItems.slice(0, 8).map((media, index) => {
                      const isSelected = selectedImageIndex === index
                      if (media.type === 'video') {
                        return (
                          <button
                            key={`video-${index}`}
                            type="button"
                            onClick={() => setSelectedImageIndex(index)}
                            className={`relative aspect-square rounded-xl overflow-hidden bg-mc-black border-2 transition-[border-color,transform] duration-150 group/vthumb md:hover:-translate-y-0.5 ${
                              isSelected ? "border-mc-red" : "border-transparent hover:border-zinc-400"
                            }`}
                            aria-label="Play product video"
                          >
                            {productImages[0] ? (
                              <Image
                                src={productImages[0]}
                                alt="Video thumbnail"
                                fill
                                sizes="120px"
                                className="object-contain p-1.5 opacity-40 group-hover/vthumb:opacity-60 transition-opacity"
                              />
                            ) : null}
                            <div className="absolute inset-0 flex flex-col items-center justify-center bg-black/40">
                              <div className="w-7 h-7 sm:w-8 sm:h-8 rounded-full bg-white/95 text-zinc-900 flex items-center justify-center shadow-md group-hover/vthumb:scale-110 transition-transform">
                                <Play className="w-3.5 h-3.5 sm:w-4 sm:h-4 fill-zinc-900 text-zinc-900 ml-0.5" />
                              </div>
                              <span className="text-[10px] font-bold text-white tracking-wide mt-1 drop-shadow-sm uppercase">Video</span>
                            </div>
                          </button>
                        )
                      }
                      return (
                        <button
                          key={`img-${index}`}
                          type="button"
                          onClick={() => setSelectedImageIndex(index)}
                          className={`relative aspect-square rounded-xl overflow-hidden bg-white border-2 transition-[border-color,transform] duration-150 md:hover:-translate-y-0.5 ${
                            isSelected ? "border-mc-black" : "border-mc-line hover:border-zinc-400"
                          }`}
                          aria-label={`Select image ${index + 1}`}
                        >
                          <Image
                            src={media.url || "/placeholder.svg"}
                            alt={`${product.name} ${index + 1}`}
                            fill
                            sizes="100px"
                            className="object-contain p-2"
                          />
                        </button>
                      )
                    })}
                  </div>
                )}
              </div>
            </div>

            {/* ─── Right: Product Info (Zytheme Autoshop Screenshot 2 Style) ─── */}
            <div className="lg:col-span-5 space-y-6">
              <div>
                <p className="mb-2 text-xs font-extrabold uppercase tracking-[0.14em] text-mc-red-dark">{product.brand || product.category_name}</p>
                <h1 className="font-display text-2xl sm:text-[32px] leading-[1.05] text-mc-black uppercase">
                  {product.name}
                </h1>

                {/* Rating + Reviews */}
                <div className="flex items-center gap-3 mt-2">
                  <div className="flex items-center text-red-600">
                    {[...Array(5)].map((_, i) => {
                      const isFilled = i + 1 <= Math.round(product.avg_rating || 0);
                      return (
                        <Star 
                          key={i} 
                          className={`w-4 h-4 text-red-600 ${
                            isFilled ? "fill-current text-red-600" : "text-gray-300"
                          }`} 
                        />
                      );
                    })}
                  </div>
                  <span className="text-[13px] text-zinc-600 font-semibold">
                    {product.avg_rating ? `${product.avg_rating.toFixed(1)} / 5` : "No ratings"} ({product.total_reviews || 0} Reviews)
                  </span>
                </div>
              </div>

              {/* Price block - ONLY MRP */}
              <div className="flex items-baseline gap-3">
                {currencyAvailable && (selectedVariant || product) ? (
                  <span className="inline-flex rounded-lg bg-mc-yellow px-4 py-2 text-3xl font-black text-mc-black">
                    {formatPriceWithSmallDecimals(
                      (selectedVariant?.price_aed && selectedVariant.price_aed > 0) ? selectedVariant.price_aed : product.price_aed,
                      (selectedVariant?.price_inr && selectedVariant.price_inr > 0) ? selectedVariant.price_inr : (product.price_inr || product.price),
                      selectedCurrency,
                      true,
                      "#111111"
                    )}
                  </span>
                ) : (
                  <span className="text-lg text-gray-500">Not available in {selectedCurrency}</span>
                )}
              </div>

              {/* Short description */}
              {product.description && (
                <p className="text-[15px] text-zinc-600 leading-relaxed">
                  {product.description}
                </p>
              )}

              {/* Variant Selector */}
              {product.variants && product.variants.length > 1 && (
                <div className="space-y-3 pt-2">
                  <span className="text-xs font-extrabold uppercase tracking-[0.08em] text-mc-black">Select variant</span>
                  <div className="flex flex-wrap gap-2">
                    {product.variants.map((v) => {
                      const isSelected = selectedVariant?.id === v.id;
                      const isAvail = hasSelectedCurrencyPrice(v);
                      const isOutOfStock = v.stock_quantity <= 0;
                      const displayName = getVariantDisplayName(v);
                      const price = selectedCurrency === 'AED'
                        ? ((v.price_aed && v.price_aed > 0) ? v.price_aed : product.price_aed)
                        : ((v.price_inr && v.price_inr > 0) ? v.price_inr : (product.price_inr || product.price));
                      const priceStr = price != null && price > 0 ? (selectedCurrency === 'AED' ? `AED ${price.toFixed(2)}` : `₹${price.toFixed(2)}`) : 'N/A';
                      return (
                        <button
                          key={v.id}
                          onClick={() => handleVariantChange(v)}
                          disabled={!isAvail}
                          aria-pressed={isSelected}
                          className={`min-h-11 px-3.5 py-2 text-[13px] font-bold rounded-lg border-2 transition-[background-color,border-color,color,transform] duration-200 active:scale-[0.97] ${
                            isSelected
                              ? "border-mc-black bg-mc-black text-white"
                              : isAvail
                              ? isOutOfStock
                                ? "border-mc-line bg-white text-zinc-500 hover:border-zinc-400 opacity-60"
                                : "border-mc-line bg-white text-mc-black hover:border-mc-black"
                              : "border-mc-line bg-zinc-50 text-zinc-400 cursor-not-allowed line-through"
                          }`}
                        >
                          {displayName} - {priceStr} {isOutOfStock ? " (Out of stock)" : ""}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* OTHER DETAILS Section (Screenshot 2) */}
              <div className="bg-white border-2 border-mc-line p-4 rounded-xl space-y-2">
                <h3 className="text-xs font-extrabold text-mc-black uppercase tracking-[0.08em] mb-2">
                  Other details
                </h3>
                <div className="grid grid-cols-2 gap-2 text-[13px]">
                  <div>
                    <span className="font-semibold text-gray-700">Product : </span>
                    <span className="text-gray-600">{product.category_name}</span>
                  </div>

                  <div>
                    <span className="font-semibold text-gray-700">Availability : </span>
                    <span className={stockQty > 0 ? "text-green-700 font-bold" : "text-zinc-500 font-bold"}>
                      {stockQty > 0 ? "In Stock" : "Out of Stock"}
                    </span>
                  </div>
                  <div>
                    <span className="font-semibold text-gray-700">Brand : </span>
                    <span className="text-mc-black font-bold">{product.brand || "Motoclub"}</span>
                  </div>
                </div>
              </div>

              {/* Quantity + Add To Cart + Wishlist OR WhatsApp Request */}
              <div className="space-y-4 pt-2">
                {stockQty > 0 && product.is_available ? (
                  <>
                    <div className="flex items-stretch gap-3">
                      <div className="flex items-center rounded-lg border-2 border-mc-line bg-white" role="group" aria-label="Quantity">
                        <button
                          onClick={() => setQuantity(Math.max(1, quantity - 1))}
                          className="w-11 h-12 flex items-center justify-center text-mc-black hover:bg-mc-soft text-lg font-bold rounded-l-md disabled:opacity-40"
                          disabled={!currencyAvailable}
                          aria-label="Decrease quantity"
                        >
                          −
                        </button>
                        <span aria-live="polite" className="w-9 text-center text-[15px] font-black">
                          {quantity}
                        </span>
                        <button
                          onClick={() => setQuantity(Math.min(stockQty, quantity + 1))}
                          className="w-11 h-12 flex items-center justify-center text-mc-black hover:bg-mc-soft text-lg font-bold rounded-r-md disabled:opacity-40"
                          disabled={!currencyAvailable}
                          aria-label="Increase quantity"
                        >
                          +
                        </button>
                      </div>

                      <Button
                        onClick={handleAddToCart}
                        className="flex-1 h-auto min-h-12 bg-mc-black hover:bg-zinc-800 text-white font-black uppercase text-[13px] tracking-wider rounded-lg transition-[background-color,transform] duration-150 active:scale-[0.97]"
                      >
                        <ShoppingCart className="w-4 h-4 mr-2" />
                        Add To Cart
                      </Button>

                      <Button
                        onClick={() => handleToggleWishlist(product)}
                        variant="outline"
                        aria-label={isInWishlist(product.id) ? 'Remove from wishlist' : 'Add to wishlist'}
                        aria-pressed={isInWishlist(product.id)}
                        className={`h-auto min-h-12 w-12 p-0 rounded-lg border-2 border-mc-line bg-white hover:bg-white transition-[color,transform] duration-150 active:scale-90 ${isInWishlist(product.id) ? 'text-mc-red' : 'text-zinc-600 hover:text-mc-red'}`}
                      >
                        <Heart className={`w-5 h-5 ${isInWishlist(product.id) ? 'fill-current' : ''}`} />
                      </Button>
                    </div>

                    <Button
                      onClick={handleBuyNow}
                      className="w-full h-auto min-h-[52px] bg-mc-red hover:bg-mc-red-dark text-white font-black uppercase text-[15px] tracking-wider rounded-lg shadow-[0_10px_24px_-10px_rgba(229,9,20,.7)] transition-[background-color,transform] duration-150 active:scale-[0.98]"
                    >
                      Buy Now
                    </Button>
                  </>
                ) : (
                  <div className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 space-y-3">
                    <div className="flex items-start gap-2.5">
                      <MessageCircle className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
                      <div>
                        <h4 className="text-sm font-bold text-emerald-900">Currently Out of Stock</h4>
                        <p className="text-xs text-emerald-700 mt-0.5 leading-relaxed">
                          Is it possible to get this product? Click below to send product details to our team on WhatsApp (<strong>8075191055</strong>) to check if we can order it for you!
                        </p>
                      </div>
                    </div>
                    <Button
                      onClick={(e) => handleWhatsAppProductRequest(e, {
                        productName: product.name,
                        productId: product.id,
                        sku: product.sku,
                        brand: product.brand,
                        priceText: selectedVariant
                          ? selectedCurrency === 'AED' && selectedVariant.price_aed
                            ? `AED ${selectedVariant.price_aed}`
                            : `₹ ${selectedVariant.price_inr || product.price}`
                          : `₹ ${product.price}`,
                        productUrl: typeof window !== 'undefined' ? window.location.href : undefined
                      })}
                      className="w-full h-auto min-h-12 whitespace-normal text-center leading-tight px-3 bg-emerald-700 hover:bg-emerald-800 text-white font-black text-[13px] uppercase tracking-wide rounded-lg flex items-center justify-center gap-2 transition-[background-color,transform] duration-150 active:scale-[0.98]"
                    >
                      <MessageCircle className="w-4 h-4 fill-white" />
                      Request Product via WhatsApp
                    </Button>
                    <div className="flex justify-between items-center pt-1">
                      <span className="text-xs text-emerald-800 font-semibold">Fast inquiry response</span>
                      <Button
                        onClick={() => handleToggleWishlist(product)}
                        variant="ghost"
                        className="text-xs text-gray-600 hover:text-gray-900 underline p-0 h-auto font-medium"
                      >
                        {isInWishlist(product.id) ? 'In Wishlist' : 'Add to Wishlist'}
                      </Button>
                    </div>
                  </div>
                )}
              </div>


            </div>
          </div>
        </div>
      </div>

      {/* Product Reviews Section */}
      <div className="bg-white border-t-[3px] border-mc-red py-12">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
            {/* Rating Summary */}
            <div className="lg:col-span-4 space-y-4">
              <h2 className="font-display text-2xl text-mc-black uppercase">Customer Reviews</h2>
              <div className="flex items-baseline gap-2">
                <span className="font-display text-5xl text-mc-black">
                  {product.avg_rating ? product.avg_rating.toFixed(1) : "0.0"}
                </span>
                <span className="text-sm text-gray-500">out of 5</span>
              </div>
              <div className="flex items-center text-red-600">
                {[...Array(5)].map((_, i) => {
                  const isFilled = i + 1 <= Math.round(product.avg_rating || 0);
                  return (
                    <Star 
                      key={i} 
                      className={`w-5 h-5 ${isFilled ? "fill-current text-red-600" : "text-gray-300"}`} 
                    />
                  );
                })}
              </div>
              <p className="text-xs text-zinc-500 font-bold uppercase tracking-wider">
                Based on {product.total_reviews || 0} customer reviews
              </p>
            </div>

            {/* Reviews List */}
            <div className="lg:col-span-8 space-y-6">
              {reviewsLoading ? (
                <div className="text-center py-6 text-sm text-gray-500">Loading reviews...</div>
              ) : reviews.length === 0 ? (
                <div className="text-center py-6 text-sm text-zinc-600 bg-mc-soft rounded-xl border-2 border-dashed border-mc-line p-6">
                  No reviews yet for this product. Be the first to share your thoughts after purchase!
                </div>
              ) : (
                <div className="space-y-4">
                  {reviews.map((r: any) => (
                    <div key={r.id} className="bg-white rounded-xl p-5 border-2 border-mc-line border-l-mc-red space-y-3">
                      <div className="flex justify-between items-start">
                        <div>
                          <h4 className="text-sm font-extrabold text-mc-black uppercase">{r.customer_name}</h4>
                          <div className="flex items-center text-red-600 mt-1">
                            {[...Array(5)].map((_, i) => (
                              <Star 
                                key={i} 
                                className={`w-3.5 h-3.5 ${i + 1 <= r.rating ? "fill-current text-red-600" : "text-gray-300"}`} 
                              />
                            ))}
                          </div>
                        </div>
                        <span className="text-xs text-zinc-500">
                          {new Date(r.created_at).toLocaleDateString(undefined, { year: 'numeric', month: 'long', day: 'numeric' })}
                        </span>
                      </div>
                      <p className="text-sm text-zinc-700 leading-relaxed">{r.review}</p>
                    </div>
                  ))}

                  {/* Pagination */}
                  {totalReviewsPages > 1 && (
                    <div className="flex items-center justify-between gap-4 bg-white p-4 rounded-xl border border-gray-100 shadow-sm mt-4">
                      <span className="text-xs text-gray-500">
                        Page {reviewsPage} of {totalReviewsPages}
                      </span>
                      <div className="flex gap-2">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={reviewsPage === 1}
                          onClick={() => setReviewsPage(prev => Math.max(prev - 1, 1))}
                        >
                          Previous
                        </Button>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={reviewsPage === totalReviewsPages}
                          onClick={() => setReviewsPage(prev => Math.min(prev + 1, totalReviewsPages))}
                        >
                          Next
                        </Button>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Recommended Products */}
      <RecommendedProducts
        currentProductId={product.id}
        categoryId={product.category_id}
      />

      {/* Mobile sticky bottom bar */}
      {product && (
        <div className="fixed bottom-[calc(80px+env(safe-area-inset-bottom))] left-2 right-2 z-[101] rounded-xl bg-white border border-mc-line p-2 lg:hidden shadow-[0_-10px_30px_-12px_rgba(0,0,0,.2)] animate-in slide-in-from-bottom-full [animation-duration:260ms] motion-reduce:animate-none">
          {stockQty <= 0 || !product.is_available ? (
            <Button
              onClick={(e) => handleWhatsAppProductRequest(e, {
                productName: product.name,
                productId: product.id,
                sku: product.sku,
                brand: product.brand,
                priceText: selectedVariant
                  ? selectedCurrency === 'AED' && selectedVariant.price_aed
                    ? `AED ${selectedVariant.price_aed}`
                    : `₹ ${selectedVariant.price_inr || product.price}`
                  : `₹ ${product.price}`,
                productUrl: typeof window !== 'undefined' ? window.location.href : undefined
              })}
              className="w-full h-12 whitespace-normal leading-tight px-3 bg-emerald-700 hover:bg-emerald-800 text-white rounded-lg text-[13px] font-black uppercase tracking-wide flex items-center justify-center gap-2 active:scale-[0.98]"
            >
              <MessageCircle className="w-4 h-4 fill-white" />
              Request Product via WhatsApp
            </Button>
          ) : (
            <div className="flex gap-3">
              <Button
                onClick={handleAddToCart}
                variant="outline"
                className="flex-1 h-12 rounded-lg border-0 bg-mc-black hover:bg-zinc-800 text-white text-[13px] font-black uppercase tracking-wide active:scale-[0.97]"
                disabled={!currencyAvailable || !selectedVariant}
              >
                <ShoppingCart className="w-4 h-4 mr-2" />
                Cart
              </Button>
              <Button
                onClick={handleBuyNow}
                className="flex-[1.3] h-12 bg-mc-red hover:bg-mc-red-dark text-white rounded-lg text-[13px] font-black uppercase tracking-wide active:scale-[0.97]"
                disabled={!currencyAvailable || !selectedVariant}
              >
                <Zap className="w-4 h-4 mr-2" />
                Buy Now
              </Button>
            </div>
          )}
        </div>
      )}

      <Footer />
    </div>
  )
}
