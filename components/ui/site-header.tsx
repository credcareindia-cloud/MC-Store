"use client"

/**
 * SiteHeader — the single Pit Lane header used on every page (replaces the two old navbars).
 * Keeps every existing feature: ERP announcement banners, search, orders/wishlist/cart counts,
 * account menu + login modal, review prompt, API categories (incl. "special" flag) and the
 * --landing-header-height variable the homepage hero relies on.
 */
import { useEffect, useRef, useState } from "react"
import Link from "next/link"
import { usePathname, useSearchParams } from "next/navigation"
import { useSelector } from "react-redux"
import { ChevronDown, Heart, LogOut, Menu, Package, ShoppingCart, User, Zap } from "lucide-react"
import type { RootState } from "@/lib/store"
import { useAuth } from "@/lib/contexts/auth-context"
import { useLoginModal } from "@/lib/stores/useLoginModal"
import MotoCartLogo from "@/components/ui/logo"
import EnhancedSearch from "@/components/ui/enhanced-search"
import Banner from "@/components/ui/banner"
import LoginModal from "@/components/auth/login-modal"
import ReviewModal from "@/components/reviews/review-modal"
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { Sheet, SheetContent, SheetTitle } from "@/components/ui/sheet"

interface Category {
  id: string | number
  name: string
  slug?: string
  is_special?: boolean
  product_count?: number
}

const pageLinks = [
  { name: "About us", href: "/about" },
  { name: "Contact us", href: "/contact" },
]

const categoryHref = (c: Category) => `/products?category=${c.slug || c.id}`

/**
 * Only show categories that have products. /api/categories already counts listed products with the same
 * eligibility rule as /api/products, so the header no longer downloads 100 products (~72 KB) per page.
 */
async function loadCategories(): Promise<Category[]> {
  try {
    const categories: Category[] = await (await fetch("/api/categories")).json()
    return categories.filter((c) => Number(c.product_count) > 0)
  } catch (error) {
    console.error("Error fetching categories:", error)
    return [
      { id: 1, name: "Parts", slug: "parts" },
      { id: 2, name: "Accessories", slug: "accessories" },
    ]
  }
}

function CountBadge({ count }: { count: number }) {
  if (count <= 0) return null
  return (
    <span key={count} className="absolute -right-1 -top-1 flex h-[18px] min-w-[18px] items-center justify-center rounded-full bg-mc-yellow animate-in zoom-in-50 [animation-duration:300ms] motion-reduce:animate-none px-1 text-[11px] font-extrabold leading-none text-mc-black">
      {count > 99 ? "99+" : count}
    </span>
  )
}

const iconBtn =
  "relative inline-flex h-11 min-w-11 items-center justify-center gap-2 rounded-lg px-2 text-white transition-colors hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mc-yellow"

const drawerItem =
  "flex min-h-12 items-center justify-between border-b border-white/5 px-5 text-[15px] font-extrabold uppercase tracking-wide animate-in fade-in slide-in-from-left-3 fill-mode-both duration-300 hover:bg-white/5 motion-reduce:animate-none"

export default function SiteHeader({ variant = "default" }: { variant?: "default" | "landing" }) {
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const headerRef = useRef<HTMLElement>(null)
  const [categories, setCategories] = useState<Category[]>([])
  const [loading, setLoading] = useState(true)
  const [scrolled, setScrolled] = useState(false)
  const [menuOpen, setMenuOpen] = useState(false)
  const [categoriesOpen, setCategoriesOpen] = useState(false)

  const cartCount = useSelector((s: RootState) => s.order.cart.reduce((sum, item) => sum + item.quantity, 0))
  const wishlistCount = useSelector((s: RootState) => s.wishlist.items.length)
  const { isAuthenticated, user, logout } = useAuth()
  const { isOpen: isLoginOpen, openModal, closeModal } = useLoginModal()

  const isLanding = variant === "landing"
  const currentPage = pathname === "/" ? "home" : pathname.split("/")[1] || "home"
  const activeCategory = pathname === "/products" ? searchParams.get("category") : null
  const isActive = (href: string) => pathname === href || pathname.startsWith(`${href}/`)

  useEffect(() => {
    loadCategories().then((c) => {
      setCategories(c)
      setLoading(false)
    })
  }, [])

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8)
    onScroll()
    window.addEventListener("scroll", onScroll, { passive: true })
    return () => window.removeEventListener("scroll", onScroll)
  }, [])

  // The homepage hero sizes itself with this variable (was set by the old landing navbar).
  useEffect(() => {
    if (!isLanding || !headerRef.current) return
    const el = headerRef.current
    const update = () => document.documentElement.style.setProperty("--landing-header-height", `${el.offsetHeight}px`)
    update()
    const observer = new ResizeObserver(update)
    observer.observe(el)
    return () => observer.disconnect()
  }, [isLanding])

  // Same banner-height mechanism as before, so the sticky header sits under ERP banners.
  useEffect(() => {
    if (isLanding) return
    const container = document.querySelector("[data-banner-container]")
    const update = () =>
      document.documentElement.style.setProperty("--banner-height", `${(container as HTMLElement | null)?.offsetHeight ?? 0}px`)
    update()
    if (!container) return
    const observer = new MutationObserver(update)
    observer.observe(container, { childList: true, subtree: true, attributes: true })
    return () => observer.disconnect()
  }, [isLanding])

  const handleLogout = async () => {
    await logout()
    setMenuOpen(false)
  }

  const accountMenu = isAuthenticated ? (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className={iconBtn} aria-label="Account menu">
          <User className="h-6 w-6" />
          <span className="hidden text-left text-xs leading-tight text-emerald-50/90 xl:block">
            Hello, {user?.name?.split(" ")[0] || "there"}
            <b className="block text-[13.5px] text-white">Account</b>
          </span>
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-64 overflow-hidden rounded-xl border-0 bg-white p-0 shadow-2xl">
        <div className="border-b-[3px] border-mc-red bg-mc-black p-4">
          <p className="font-bold text-white">{user?.name || "Account"}</p>
          <p className="truncate text-sm text-zinc-400">{user?.email || user?.phone}</p>
        </div>
        <div className="p-2">
          <DropdownMenuItem asChild className="cursor-pointer rounded-lg p-3">
            <Link href="/dashboard" className="flex items-center gap-3 font-semibold text-zinc-800">
              <User className="h-4 w-4" /> My Profile
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild className="cursor-pointer rounded-lg p-3">
            <Link href="/orders" className="flex items-center gap-3 font-semibold text-zinc-800">
              <Package className="h-4 w-4" /> My Orders
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem onClick={handleLogout} className="cursor-pointer rounded-lg p-3 font-semibold text-mc-red">
            <LogOut className="mr-3 h-4 w-4" /> Logout
          </DropdownMenuItem>
        </div>
      </DropdownMenuContent>
    </DropdownMenu>
  ) : (
    <button type="button" onClick={openModal} className={iconBtn} aria-label="Sign in">
      <User className="h-6 w-6" />
      <span className="hidden text-left text-xs leading-tight text-emerald-50/90 xl:block">
        Hello, sign in
        <b className="block text-[13.5px] text-white">Account</b>
      </span>
    </button>
  )

  return (
    <>
      {!isLanding && (
        <div data-banner-container>
          <Banner page={currentPage} />
        </div>
      )}

      <header
        ref={headerRef}
        className={`sticky z-40 bg-mc-green text-white transition-shadow duration-200 ${scrolled ? "shadow-[0_10px_24px_-12px_rgba(0,0,0,.6)]" : ""}`}
        style={{ top: isLanding ? 0 : "var(--banner-height, 0px)" }}
      >
        {/* Main row */}
        <div className="mx-auto flex max-w-7xl flex-wrap items-center gap-x-4 gap-y-2 px-3.5 py-2 sm:px-6 lg:h-[78px] lg:flex-nowrap lg:gap-7 lg:py-0">
          <button type="button" onClick={() => setMenuOpen(true)} className={`${iconBtn} -ml-2 lg:hidden`} aria-label="Open menu">
            <Menu className="h-6 w-6" />
          </button>

          <Link href="/" aria-label="MotoCart home" className="flex min-h-11 shrink-0 items-center">
            <MotoCartLogo className="h-8 w-auto sm:h-9" />
          </Link>

          <div className="order-last w-full lg:order-none lg:max-w-3xl lg:flex-1">
            <EnhancedSearch className="w-full" placeholder="What part are you looking for?" />
          </div>

          <div className="ml-auto flex items-center gap-0.5 lg:gap-2">
            <Link href="/orders" className={`${iconBtn} hidden lg:inline-flex`} aria-label="My orders">
              <Package className="h-6 w-6" />
              <span className="hidden text-left text-xs leading-tight text-emerald-50/90 xl:block">
                My<b className="block text-[13.5px] text-white">Orders</b>
              </span>
            </Link>
            <div className="hidden lg:block">{accountMenu}</div>
            <Link href="/wishlist" className={iconBtn} aria-label={`Wishlist, ${wishlistCount} items`}>
              <Heart className={`h-6 w-6 ${wishlistCount > 0 ? "fill-mc-red text-mc-red" : ""}`} />
              <CountBadge count={wishlistCount} />
            </Link>
            <Link href="/order" className={iconBtn} aria-label={`Cart, ${cartCount} items`}>
              <ShoppingCart className="h-6 w-6" />
              <CountBadge count={cartCount} />
            </Link>
          </div>
        </div>

        {/* Desktop category bar */}
        <nav aria-label="Categories" className="hidden border-b-[3px] border-mc-red bg-white text-mc-black lg:block">
          <div className="mx-auto flex h-12 max-w-7xl items-stretch px-6 text-[13px] font-extrabold uppercase tracking-wide">
            <div className="group relative -ml-6 flex">
              <Link
                href="/products"
                className="flex items-center gap-2 bg-mc-red px-5 text-white"
                aria-haspopup="true"
              >
                <Menu className="h-4 w-4" /> Categories <ChevronDown className="h-4 w-4" />
              </Link>
              <div className="invisible absolute left-0 top-full z-50 w-64 translate-y-2 rounded-b-xl border-t-[3px] border-mc-red bg-white p-2 normal-case tracking-normal opacity-0 shadow-2xl transition-all duration-200 group-focus-within:visible group-focus-within:translate-y-0 group-focus-within:opacity-100 group-hover:visible group-hover:translate-y-0 group-hover:opacity-100 motion-reduce:transition-none">
                <Link href="/products" className="block rounded-lg px-3 py-2.5 text-sm font-bold hover:bg-mc-soft">
                  All products
                </Link>
                <div className="max-h-80 overflow-y-auto">
                  {categories.map((c) => (
                    <Link
                      key={c.id}
                      href={categoryHref(c)}
                      className="flex items-center justify-between rounded-lg px-3 py-2 text-sm font-semibold text-zinc-700 transition-[color,transform] duration-150 hover:translate-x-1 hover:text-mc-red"
                    >
                      {c.name}
                      {c.is_special && <span className="text-mc-red">★</span>}
                    </Link>
                  ))}
                </div>
              </div>
            </div>

            <div className="flex min-w-0 flex-1 items-stretch overflow-x-auto scrollbar-hide [mask-image:linear-gradient(to_right,#000_calc(100%-48px),transparent)]">
              {loading
                ? [64, 80, 72, 96].map((w, i) => (
                    <span key={i} className="my-3.5 ml-4 animate-pulse rounded bg-zinc-200" style={{ width: w }} />
                  ))
                : categories.map((c) => {
                    const active = activeCategory === String(c.slug || c.id)
                    return (
                      <Link
                        key={c.id}
                        href={categoryHref(c)}
                        aria-current={active ? "page" : undefined}
                        className={`relative flex shrink-0 items-center gap-1 whitespace-nowrap px-3.5 transition-colors hover:text-mc-red after:absolute after:inset-x-3.5 after:-bottom-[3px] after:h-[3px] after:origin-left after:bg-mc-black after:transition-transform after:duration-200 ${
                          active ? "text-mc-red after:scale-x-100" : "after:scale-x-0 hover:after:scale-x-100"
                        }`}
                      >
                        {c.name}
                        {c.is_special && <span className="text-mc-red">★</span>}
                      </Link>
                    )
                  })}
            </div>

            <div className="flex shrink-0 items-stretch">
              {pageLinks.map((l) => (
                <Link
                  key={l.href}
                  href={l.href}
                  aria-current={isActive(l.href) ? "page" : undefined}
                  className={`flex items-center whitespace-nowrap px-3.5 transition-colors hover:text-mc-red ${isActive(l.href) ? "text-mc-red" : ""}`}
                >
                  {l.name}
                </Link>
              ))}
              <Link href="/products/trending" className="-mr-3.5 flex items-center gap-1.5 whitespace-nowrap px-3.5 text-mc-red">
                <Zap className="h-4 w-4" /> Trending
              </Link>
            </div>
          </div>
        </nav>

      </header>

      {/* Mobile menu drawer (Radix dialog: focus trap, Esc to close, slide animation) */}
      <Sheet open={menuOpen} onOpenChange={setMenuOpen}>
        <SheetContent side="left" className="z-[110] w-[86%] max-w-sm overflow-y-auto border-0 bg-mc-green p-0 text-white">
          <SheetTitle className="flex h-16 items-center border-b border-white/10 px-5">
            <MotoCartLogo className="h-8 w-auto" />
          </SheetTitle>
          <nav aria-label="Menu" className="pb-6">
            {[
              { name: "Home", href: "/" },
              { name: "All products", href: "/products" },
              { name: "Trending", href: "/products/trending" },
            ].map((item, i) => (
              <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)} style={{ animationDelay: `${120 + i * 40}ms` }} className={drawerItem}>
                {item.name}
              </Link>
            ))}
            <button
              type="button"
              onClick={() => setCategoriesOpen((o) => !o)}
              aria-expanded={categoriesOpen}
              style={{ animationDelay: "240ms" }}
              className={`${drawerItem} w-full`}
            >
              Categories
              <ChevronDown className={`h-5 w-5 transition-transform ${categoriesOpen ? "rotate-180" : ""}`} />
            </button>
            {categoriesOpen &&
              categories.map((c) => (
                <Link
                  key={c.id}
                  href={categoryHref(c)}
                  onClick={() => setMenuOpen(false)}
                  className="flex min-h-11 items-center border-b border-white/5 bg-white/[0.03] pl-9 pr-5 text-sm font-semibold text-zinc-300 hover:bg-white/5 hover:text-white"
                >
                  {c.name}
                  {c.is_special && <span className="ml-1 text-mc-yellow">★</span>}
                </Link>
              ))}
            {[
              { name: "My orders", href: "/orders" },
              { name: `Cart${cartCount ? ` (${cartCount})` : ""}`, href: "/order" },
              { name: "Wishlist", href: "/wishlist" },
              ...(isAuthenticated ? [{ name: "My profile", href: "/dashboard" }] : []),
              ...pageLinks,
            ].map((item, i) => (
              <Link key={item.href} href={item.href} onClick={() => setMenuOpen(false)} style={{ animationDelay: `${280 + i * 40}ms` }} className={drawerItem}>
                {item.name}
              </Link>
            ))}
            <div className="px-5 pt-5">
              {isAuthenticated ? (
                <button type="button" onClick={handleLogout} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-white/10 font-bold">
                  <LogOut className="h-4 w-4" /> Logout
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false)
                    openModal()
                  }}
                  className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg bg-mc-red font-bold"
                >
                  <User className="h-4 w-4" /> Sign in
                </button>
              )}
            </div>
          </nav>
        </SheetContent>
      </Sheet>

      <LoginModal isOpen={isLoginOpen} onClose={closeModal} />
      {!isLanding && <ReviewModal isAuthenticated={isAuthenticated} />}
    </>
  )
}
