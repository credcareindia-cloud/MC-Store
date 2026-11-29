"use client"

import { Suspense } from "react"
import SiteHeader from "@/components/ui/site-header"
import { NavbarSkeleton } from "@/components/ui/navbar-skeleton"

// All pages share the Pit Lane SiteHeader; this wrapper keeps existing imports working.
export default function Navbar() {
  return (
    <Suspense fallback={<NavbarSkeleton />}>
      <SiteHeader />
    </Suspense>
  )
}
