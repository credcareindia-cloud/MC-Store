"use client"

import { Suspense } from "react"
import SiteHeader from "@/components/ui/site-header"
import { NavbarSkeleton } from "@/components/ui/navbar-skeleton"

// The homepage uses the same SiteHeader; "landing" keeps its previous behaviour
// (no announcement banner or review prompt, and it sets --landing-header-height for the hero).
export default function LandingNavbar() {
  return (
    <Suspense fallback={<NavbarSkeleton />}>
      <SiteHeader variant="landing" />
    </Suspense>
  )
}
