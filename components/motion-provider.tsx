"use client"

import type { ReactNode } from "react"
import { MotionConfig } from "framer-motion"

// Framer Motion respects the visitor's "reduce motion" OS setting everywhere in the app.
export function MotionProvider({ children }: { children: ReactNode }) {
  return <MotionConfig reducedMotion="user">{children}</MotionConfig>
}
