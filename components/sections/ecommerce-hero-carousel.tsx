"use client"

import { useState, useEffect, useCallback, useRef, useMemo } from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import Link from "next/link"
import Image from "next/image"

export interface EcommerceBanner {
  id: number
  device_id: number
  category: string
  name: string
  notes: string | null
  website: string | null
  is_active: boolean
  sort_order: number
  metadata: {
    images?: Array<{ url: string } | string>
    imageUrl?: string
    subtitle?: string
    badgeText?: string
    ctaText?: string
    secondaryCtaText?: string
    themeColor?: string
    bannerType?: "custom" | "product_carousel"
    selectedProductIds?: number[]
    highlights?: string[]
  }
}

export interface CarouselSlide {
  slideId: string
  bannerId: number
  name: string
  notes: string | null
  website: string | null
  imageUrl: string
  metadata: EcommerceBanner["metadata"]
}

const DEFAULT_BANNERS: EcommerceBanner[] = [
  {
    id: 1,
    device_id: 1,
    category: "ecommerce_banner",
    name: "Modern Car Infotainment Systems",
    notes: "Upgrade Your Ride. Smarter. Sharper. Connected.",
    website: "/products",
    is_active: true,
    sort_order: 1,
    metadata: {
      subtitle: "Premium automotive electronics & accessories",
      ctaText: "Shop Now",
      imageUrl: "/vehicle-spare-parts.jpg",
    },
  },
  {
    id: 2,
    device_id: 1,
    category: "ecommerce_banner",
    name: "See Better. Drive Better",
    notes: "Premium headlamps designed for improved visibility and modern styling.",
    website: "/products",
    is_active: true,
    sort_order: 2,
    metadata: {
      subtitle: "Lighting upgrades for every drive",
      ctaText: "Shop Head Lamps",
      imageUrl: "https://images.unsplash.com/photo-1489824904134-891ab64532f1?q=80&w=2000&auto=format&fit=crop",
    },
  },
]

function extractSlidesFromBanners(banners: EcommerceBanner[]): CarouselSlide[] {
  const slides: CarouselSlide[] = []

  banners.forEach((banner, bannerIdx) => {
    const meta = banner.metadata || {}
    let imageUrls: string[] = []

    if (Array.isArray(meta.images) && meta.images.length > 0) {
      imageUrls = meta.images
        .map((img: { url?: string; imageUrl?: string; src?: string } | string) => {
          if (typeof img === "string") return img
          if (img && typeof img === "object") return img.url || img.imageUrl || img.src || ""
          return ""
        })
        .filter(Boolean)
    }

    if (imageUrls.length === 0 && meta.imageUrl) {
      imageUrls = [meta.imageUrl]
    }

    if (imageUrls.length === 0) {
      imageUrls = ["/vehicle-spare-parts.jpg"]
    }

    imageUrls.forEach((url, imgIdx) => {
      slides.push({
        slideId: `${banner.id || bannerIdx}-${imgIdx}`,
        bannerId: banner.id,
        name: banner.name,
        notes: banner.notes,
        website: banner.website,
        imageUrl: url,
        metadata: meta,
      })
    })
  })

  return slides
}

/* ===================== Pit Lane hero (Phase 2) =====================
 * Same data as before: /api/ecommerce-banners (managed by the ERP). Field mapping:
 *   eyebrow tag  ← metadata.badgeText || metadata.subtitle
 *   headline     ← name            description ← notes
 *   button       ← metadata.ctaText → website       sticker ← metadata.highlights[0]
 */
function HeroSkeleton() {
  return (
    <section className="mx-auto max-w-7xl px-3.5 pt-3 sm:px-6 sm:pt-5" aria-busy="true">
      <div className="h-[460px] animate-pulse rounded-2xl bg-zinc-900 md:h-[clamp(420px,62vh,560px)]" />
    </section>
  )
}

// ERP links that are not a path or http(s) URL (e.g. "sdf") behave like an empty link instead of a broken one
const safeHref = (website: string | null) =>
  website && /^(\/|https?:\/\/)/.test(website.trim()) ? website.trim() : "/products"

function PitLaneHero({ slides }: { slides: CarouselSlide[] }) {
  const [index, setIndex] = useState(0)
  const [paused, setPaused] = useState(false)
  const [reduced, setReduced] = useState(false)
  const touchStartX = useRef<number | null>(null)
  const count = slides.length

  useEffect(() => {
    const mq = window.matchMedia("(prefers-reduced-motion: reduce)")
    setReduced(mq.matches)
    const on = () => setReduced(mq.matches)
    mq.addEventListener?.("change", on)
    return () => mq.removeEventListener?.("change", on)
  }, [])

  const go = useCallback((i: number) => setIndex(((i % count) + count) % count), [count])

  // Autoplay every 6 s; paused on hover/focus and off for reduced-motion visitors.
  useEffect(() => {
    if (count <= 1 || paused || reduced) return
    const t = setTimeout(() => go(index + 1), 6000)
    return () => clearTimeout(t)
  }, [index, count, paused, reduced, go])

  const slide = slides[index]
  const meta = slide.metadata || {}
  const sticker = meta.highlights?.[0]

  return (
    <section className="mx-auto max-w-7xl px-3.5 pt-3 sm:px-6 sm:pt-5" aria-roledescription="carousel" aria-label="Featured offers">
      <div
        className="group relative flex min-h-[460px] flex-col justify-end overflow-hidden rounded-2xl bg-mc-black text-white md:min-h-[clamp(420px,62vh,560px)] md:flex-row md:items-center md:justify-start"
        onMouseEnter={() => setPaused(true)}
        onMouseLeave={() => setPaused(false)}
        onFocus={() => setPaused(true)}
        onBlur={() => setPaused(false)}
        onTouchStart={(e) => (touchStartX.current = e.touches[0].clientX)}
        onTouchEnd={(e) => {
          if (touchStartX.current === null) return
          const diff = touchStartX.current - e.changedTouches[0].clientX
          if (diff > 40) go(index + 1)
          else if (diff < -40) go(index - 1)
          touchStartX.current = null
        }}
      >
        {/* Photos: crossfade. Mobile = top area; desktop = right side behind a slanted edge. */}
        <div className="absolute inset-x-0 top-0 h-[270px] sm:h-[320px] md:inset-y-0 md:left-auto md:right-0 md:h-full md:w-[60%] md:[clip-path:polygon(18%_0,100%_0,100%_100%,0_100%)]">
          {slides.map((s, i) => (
            <Image
              key={s.slideId}
              src={s.imageUrl}
              alt={i === index ? s.name || "Promo banner" : ""}
              fill
              priority={i === 0}
              sizes="(max-width: 768px) 100vw, 60vw"
              className={`object-cover object-center transition-opacity duration-500 ${i === index ? "opacity-100" : "opacity-0"}`}
            />
          ))}
          <div className="absolute inset-0 bg-gradient-to-b from-transparent via-transparent to-mc-black md:bg-gradient-to-r md:from-mc-black/40 md:via-transparent md:to-transparent" />
        </div>

        {/* Red race stripes along the slanted edge (decorative) */}
        <div
          aria-hidden
          className="pointer-events-none absolute inset-y-0 hidden w-[16%] md:block md:left-[39%]"
          style={{
            background:
              "repeating-linear-gradient(-60deg,transparent 0 26px,rgba(229,9,20,.95) 26px 42px,transparent 42px 58px,rgba(229,9,20,.45) 58px 64px)",
            clipPath: "polygon(55% 0,100% 0,45% 100%,0 100%)",
          }}
        />

        {sticker && (
          <div
            key={`st-${slide.slideId}`}
            className="absolute left-4 top-4 z-20 flex h-20 w-20 -rotate-12 items-center justify-center rounded-full bg-mc-yellow p-2 text-center text-[13px] font-black uppercase leading-tight text-mc-black shadow-xl animate-in zoom-in-50 spin-in-12 fill-mode-both delay-500 duration-500 md:left-auto md:right-8 md:top-7 md:h-28 md:w-28 md:text-base motion-reduce:animate-none"
          >
            {sticker}
          </div>
        )}

        {/* Copy is in normal flow so the card grows with it (no clipping). All slides share one grid cell:
            the card always fits the longest banner, so changing slides never changes the height. */}
        <div className="relative z-10 grid px-5 pb-16 pt-[230px] sm:pt-[280px] md:w-[46%] md:px-8 md:pb-20 md:pt-12 lg:px-14">
          {slides.map((s, i) => {
            const m = s.metadata || {}
            const tag = m.badgeText || m.subtitle
            const active = i === index
            return (
              <div
                key={active ? `tx-${s.slideId}` : s.slideId}
                aria-hidden={!active}
                className={`[grid-area:1/1] flex flex-col justify-end md:justify-center ${active ? "" : "invisible"}`}
              >
          {tag && (
            <span className={`mb-3 inline-block w-fit -skew-x-12 bg-mc-yellow px-2.5 py-1 text-[11px] font-black uppercase tracking-[0.1em] text-mc-black md:text-xs ${active ? "animate-in fade-in slide-in-from-left-4 fill-mode-both delay-100 duration-500 motion-reduce:animate-none" : ""}`}>
              <span className="inline-block skew-x-12">{tag}</span>
            </span>
          )}
          <h2 className={`font-display text-[34px]/[0.95] uppercase [overflow-wrap:anywhere] sm:text-[42px]/[0.95] md:text-[48px]/[0.95] lg:text-[64px]/[0.95] ${active ? "animate-in fade-in slide-in-from-bottom-6 fill-mode-both delay-200 duration-700 motion-reduce:animate-none" : ""}`}>
            {s.name}
          </h2>
          {s.notes && (
            <p className={`mt-3 max-w-sm text-sm leading-relaxed text-zinc-300 md:mt-5 md:text-base ${active ? "animate-in fade-in slide-in-from-bottom-3 fill-mode-both delay-300 duration-500 motion-reduce:animate-none" : ""}`}>
              {s.notes}
            </p>
          )}
          <Link
            href={safeHref(s.website)}
            tabIndex={active ? undefined : -1}
            className={`group/cta relative mt-4 inline-flex h-12 w-fit shrink-0 items-center whitespace-nowrap gap-2 overflow-hidden rounded-md bg-mc-red px-6 text-sm font-black uppercase tracking-wide text-white transition-[background-color,transform] duration-150 hover:bg-mc-red-dark active:scale-[0.97] md:mt-7 md:h-[52px] md:text-[15px] ${active ? "animate-in fade-in slide-in-from-bottom-3 fill-mode-both delay-500 [animation-duration:500ms] motion-reduce:animate-none" : ""}`}
          >
            {m.ctaText || "Shop Now"}
            <ChevronRight className="h-4 w-4 transition-transform group-hover/cta:translate-x-1" />
          </Link>
              </div>
            )
          })}
        </div>

        {/* Progress dots: active one fills over the 6 s autoplay */}
        {count > 1 && (
          <div className="absolute bottom-3 left-5 z-20 flex gap-1 md:bottom-6 md:left-12 lg:left-14" role="tablist" aria-label="Choose slide">
            {slides.map((s, i) => (
              <button
                key={s.slideId}
                type="button"
                role="tab"
                aria-selected={i === index}
                aria-label={`Slide ${i + 1} of ${count}`}
                onClick={() => go(i)}
                className="flex h-11 w-9 items-center"
              >
                <span className="relative block h-[3px] w-full overflow-hidden rounded-full bg-white/30">
                  {i === index && (
                    <span
                      key={`p-${index}-${paused}`}
                      className={`absolute inset-0 origin-left bg-white ${reduced ? "" : "animate-[mc-progress_6s_linear_forwards]"}`}
                      style={{ animationPlayState: paused ? "paused" : "running" }}
                    />
                  )}
                </span>
              </button>
            ))}
          </div>
        )}

        {count > 1 && (
          <div className="absolute bottom-5 right-5 z-20 hidden gap-2 opacity-0 transition-opacity group-hover:opacity-100 group-focus-within:opacity-100 md:flex">
            <button type="button" onClick={() => go(index - 1)} aria-label="Previous slide" className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15 backdrop-blur hover:bg-mc-red">
              <ChevronLeft className="h-5 w-5" />
            </button>
            <button type="button" onClick={() => go(index + 1)} aria-label="Next slide" className="flex h-11 w-11 items-center justify-center rounded-full bg-white/15 backdrop-blur hover:bg-mc-red">
              <ChevronRight className="h-5 w-5" />
            </button>
          </div>
        )}
      </div>
    </section>
  )
}

export default function EcommerceHeroCarousel() {
  const [banners, setBanners] = useState<EcommerceBanner[]>([])
  const [loading, setLoading] = useState(true)

  // Unchanged: banners come from the ERP via /api/ecommerce-banners, with the same fallbacks.
  useEffect(() => {
    async function fetchBanners() {
      try {
        const res = await fetch("/api/ecommerce-banners")
        if (res.ok) {
          const data = await res.json()
          if (Array.isArray(data) && data.length > 0) {
            setBanners(data)
          } else {
            setBanners(DEFAULT_BANNERS)
          }
        } else {
          setBanners(DEFAULT_BANNERS)
        }
      } catch (err) {
        console.error("Failed to load banners from master_data:", err)
        setBanners(DEFAULT_BANNERS)
      } finally {
        setLoading(false)
      }
    }
    fetchBanners()
  }, [])

  const slides = useMemo(() => extractSlidesFromBanners(banners), [banners])

  if (loading) return <HeroSkeleton />
  if (slides.length === 0) return null
  return <PitLaneHero slides={slides} />
}
