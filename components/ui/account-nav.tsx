"use client"

import Link from "next/link"
import { usePathname } from "next/navigation"
import { Heart, Package, User } from "lucide-react"

const links = [
  { href: "/dashboard", label: "Profile", icon: User },
  { href: "/orders", label: "My orders", icon: Package },
  { href: "/wishlist", label: "Wishlist", icon: Heart },
]

/** Shared account tabs linking the existing account pages (presentation only). */
export default function AccountNav() {
  const pathname = usePathname()
  return (
    <nav aria-label="Account" className="border-b border-mc-line bg-white">
      <div className="mx-auto flex max-w-7xl gap-1 overflow-x-auto px-3 scrollbar-hide sm:px-6">
        {links.map(({ href, label, icon: Icon }) => {
          const active = pathname === href
          return (
            <Link
              key={href}
              href={href}
              aria-current={active ? "page" : undefined}
              className={`relative flex min-h-12 shrink-0 items-center gap-2 px-3 text-[13px] font-extrabold uppercase tracking-wide transition-colors after:absolute after:inset-x-3 after:bottom-0 after:h-[3px] after:rounded-t after:transition-transform after:duration-200 ${
                active ? "text-mc-black after:scale-x-100 after:bg-mc-red" : "text-zinc-500 hover:text-mc-black after:scale-x-0 after:bg-mc-black hover:after:scale-x-100"
              }`}
            >
              <Icon className="h-4 w-4" />
              {label}
            </Link>
          )
        })}
      </div>
    </nav>
  )
}
