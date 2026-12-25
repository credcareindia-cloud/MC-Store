"use client"

export const dynamic = "force-dynamic"

import { useSelector, useDispatch } from "react-redux"
import { addToCart } from "@/lib/store/slices/orderSlice"
import { removeFromWishlistAPI } from "@/lib/store/slices/wishlistSlice" 
import type { RootState, AppDispatch } from "@/lib/store"
import { useSettings } from "@/lib/contexts/settings-context"
import { useCurrency } from "@/lib/contexts/currency-context"
import { useAuth } from "@/lib/contexts/auth-context"
import {useRouter} from "next/navigation"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Badge } from "@/components/ui/badge"
import { Heart, ShoppingCart, Star, Trash2, ArrowLeft, Globe } from "lucide-react"
import Image from "next/image"
import Link from "next/link"
import Navbar from "@/components/ui/navbar"
import AccountNav from "@/components/ui/account-nav"
import Footer from "@/components/ui/footer"

export default function WishlistPage() {
  const dispatch = useDispatch<AppDispatch>()
  const { user } = useAuth()
  const wishlistItems = useSelector((state: RootState) => state.wishlist.items)
  const { formatPrice } = useSettings()
  const { selectedCurrency, formatPrice: formatCurrencyPrice } = useCurrency()
  const router = useRouter()
  const hasSelectedCurrencyPrice = (item: any) => {
    // Check if product has variants with pricing for selected currency
    if (!item.variants || !Array.isArray(item.variants) || item.variants.length === 0) {
      // Fallback to old structure if no variants
      if (selectedCurrency === 'AED') {
        return item.price_aed && item.price_aed > 0
      } else if (selectedCurrency === 'INR') {
        return item.price_inr && item.price_inr > 0
      }
      return true
    }

    // Check variants for availability in selected currency
    if (selectedCurrency === 'AED') {
      return item.variants.some((variant: any) =>
        variant.available_aed && variant.price_aed && variant.price_aed > 0
      )
    } else if (selectedCurrency === 'INR') {
      return item.variants.some((variant: any) =>
        variant.available_inr && variant.price_inr && variant.price_inr > 0
      )
    }
    return true
  }

  const currencyFilteredItems = wishlistItems.filter(item => hasSelectedCurrencyPrice(item))

  const handleRemoveFromWishlist = async (productId: number) => {
    try {
      await dispatch(removeFromWishlistAPI(productId)).unwrap()
    } catch (error) {
      console.error('Failed to remove from wishlist:', error)
      alert('Failed to remove item from wishlist. Please try again.')
    }
  }

  const handleCheckout = (item: any) => {
    if (!item.is_available) return
    const variant = item.selectedVariant || (item.variants && item.variants.length > 0 ? item.variants[0] : undefined)
    dispatch(addToCart({
      menuItem: item,
      quantity: 1,
      selectedCurrency,
      userId: user?.id,
      variant_id: variant?.id,
      selected_variant: variant,
    }))
    router.push('/order')
  }
  
  return (
    <main className="min-h-screen bg-mc-soft">
      <Navbar />
      <AccountNav />
      
      <div className="max-w-7xl mx-auto px-4 py-8">
        <div className="flex items-center justify-between mb-8">
          <div className="flex items-center gap-4">
            <Button asChild variant="ghost" className="h-11 w-11 p-0">
              <Link href="/" aria-label="Back to home">
                <ArrowLeft className="w-5 h-5" />
              </Link>
            </Button>
            <div className="flex items-center gap-3">
              <Heart className="w-8 h-8 text-mc-red fill-mc-red" />
              <div>
                <h1 className="font-display text-3xl sm:text-4xl uppercase text-mc-black">My Wishlist</h1>
                
                <p className="text-gray-600">
                  {currencyFilteredItems.length} {currencyFilteredItems.length === 1 ? 'item' : 'items'} available
                </p>
              </div>
            </div>
          </div>
          
        </div>

        {wishlistItems.length === 0 ? (
          <div className="text-center py-16">
            <Heart className="w-16 h-16 mx-auto mb-4 text-zinc-300" strokeWidth={1.25} />
            <h3 className="font-display text-2xl uppercase text-mc-black mb-2">Your wishlist is empty</h3>
            <p className="text-zinc-600 mb-6">Start adding products you love to your wishlist!</p>
            <Link href="/products">
              <Button className="h-12 bg-mc-red hover:bg-mc-red-dark text-white px-8 rounded-lg font-black uppercase tracking-wide">
                Browse products
              </Button>
            </Link>
          </div>
        ) : currencyFilteredItems.length === 0 ? (
          <div className="text-center py-16">
            <Globe className="w-16 h-16 mx-auto mb-4 text-zinc-300" strokeWidth={1.25} />
            <h3 className="text-2xl font-semibold text-gray-900 mb-2">No items available in India (INR)</h3>
            <p className="text-zinc-600 mb-6">
              You have {wishlistItems.length} items in your wishlist, but none have INR pricing available for India.
            </p>
            <div className="flex justify-center gap-4">
              <Link href="/products">
                <Button className="h-12 bg-mc-red hover:bg-mc-red-dark text-white px-8 rounded-lg font-black uppercase tracking-wide">
                  Browse products
                </Button>
              </Link>
            </div>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-6">
            {currencyFilteredItems.map((item) => (
              <Card key={item.id} className="bg-white rounded-xl border-2 border-mc-line shadow-none overflow-hidden transition-[border-color,box-shadow,transform] duration-200 md:hover:-translate-y-1 md:hover:border-mc-red md:hover:shadow-[0_16px_30px_-14px_rgba(229,9,20,.5)]">
                <div className="relative bg-mc-soft">
                  <Link href={`/product/${item.id}`}>
                    <Image
                      src={item.image_urls?.[0] || item.image_url || `/placeholder.svg?height=200&width=200&query=${encodeURIComponent(item.name)}`}
                      alt={item.name}
                      width={300}
                      height={300}
                      className="w-full h-48 object-contain p-3 transition-transform duration-300 md:hover:scale-105"
                    />
                  </Link>
                  
                  <Button
                    onClick={() => handleRemoveFromWishlist(item.id)}
                    aria-label={`Remove ${item.name} from wishlist`}
                    variant="ghost"
                    size="sm"
                    className="absolute top-1.5 right-1.5 flex h-11 w-11 items-center justify-center rounded-full bg-white shadow-md hover:text-mc-red active:scale-90 transition-transform"
                  >
                    <Trash2 className="w-4 h-4 text-zinc-600" />
                  </Button>

                  {item.shop_category && item.brand && (
                    <Badge className="absolute bottom-2 left-2 bg-zinc-900 text-white text-xs font-medium">
                      {item.brand}
                    </Badge>
                  )}

                  {/* Condition type badge */}
                  {item.condition_type && item.condition_type !== 'none' && (
                    <Badge className="absolute bottom-2 right-2 bg-zinc-700 text-white text-xs capitalize font-medium">
                      {item.condition_type === 'first-copy' ? '1st Copy' : 
                       item.condition_type === 'second-copy' ? '2nd Copy' : 
                       item.condition_type}
                    </Badge>
                  )}

                  {/* Currency badge */}
                  <Badge className="absolute top-2 left-2 bg-zinc-800 text-white text-xs font-medium">
                    {item.is_new ? 'New' : item.is_featured ? 'Featured' : 'FAV'}
                  </Badge>
                </div>

                <CardContent className="p-4">
                  <div className="flex items-start justify-between mb-2">
                    <div>
                      <p className="inline-flex rounded-md bg-mc-yellow px-2 py-0.5 text-mc-black font-black text-lg">
                        {item.variants && item.variants.length > 0
                          ? formatCurrencyPrice(item.variants[0].price_aed, item.variants[0].price_inr, item.default_currency)
                          : formatCurrencyPrice(item.price_aed, item.price_inr, item.default_currency)
                        }
                      </p>
                      {item.selectedVariant && (
                        <p className="text-xs text-gray-500">
                          Variant: {item.selectedVariant.name}
                        </p>
                      )}
                      {item.variants && item.variants.length > 0 && (
                        <p className="text-xs text-gray-500">
                          {item.variants.length} variant{item.variants.length > 1 ? 's' : ''} available
                        </p>
                      )}
                    </div>
                  </div>

                  <h3 className="text-[15px] font-bold text-mc-black line-clamp-2 mb-2">
                    {item.name}
                  </h3>

                  {item.brand && (
                    <p className="text-xs text-zinc-600 font-medium mb-1">
                      Brand: {item.brand}
                    </p>
                  )}


                  <div className="space-y-2">
                    <Button
                      onClick={() => handleCheckout(item)}
                      className="w-full h-11 bg-mc-black hover:bg-mc-red text-white rounded-lg text-xs font-black uppercase tracking-wide flex items-center justify-center gap-2 transition-[background-color,transform] active:scale-[0.97]"
                      disabled={!item.is_available}
                    >
                      <ShoppingCart className="w-4 h-4" />
                      {item.is_available ? 'Checkout' : 'Unavailable'}
                    </Button>

                    <Button
                      onClick={() => handleRemoveFromWishlist(item.id)}
                      variant="outline"
                      className="w-full h-11 text-mc-black border-2 border-mc-line hover:bg-mc-soft rounded-lg text-xs font-bold uppercase tracking-wide flex items-center justify-center gap-2"
                    >
                      <Heart className="w-4 h-4 fill-zinc-400 text-zinc-600" />
                      Remove from Wishlist
                    </Button>
                  </div>
                </CardContent>
              </Card>
            ))}
          </div>
        )}

        {/* Summary section for filtered results */}
        {wishlistItems.length > 0 && currencyFilteredItems.length !== wishlistItems.length && (
          <div className="mt-8 p-4 bg-zinc-50 border border-zinc-200 rounded-lg">
            <div className="flex items-center gap-2 mb-2">
              <Globe className="w-5 h-5 text-zinc-600 shrink-0" />
             <p className="text-zinc-700 text-sm">
              Showing {currencyFilteredItems.length} of {wishlistItems.length} items with INR pricing for India.
            </p>
            </div>
            
          </div>
        )}
      </div>

      <Footer />
    </main>
  )
}
