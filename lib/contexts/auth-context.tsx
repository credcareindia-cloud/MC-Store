"use client"

import { createContext, useContext, useEffect, useState, type ReactNode } from "react"
import { THIRD_PARTY_SIGNIN_ENABLED } from "@/lib/config/third-party-signin"

interface User {
  id: number | string   
  email: string
  phone?: string
  name?: string
  isVerified: boolean
  createdAt?: string
  image?: string
}

interface AuthContextType {
  user: User | null
  loading: boolean
  loginWithPassword: (identifier: string, password: string) => Promise<{ requiresVerification?: boolean; email?: string }>
  registerWithPassword: (name: string, identifier: string, password: string) => Promise<{ requiresVerification?: boolean; email?: string }>
  loginWithGoogle: (data: { credential?: string; token?: string; email?: string; name?: string; image?: string }) => Promise<void>
  login: (email: string, otp: string, name?: string) => Promise<{ requiresPasswordSetup?: boolean }>
  register: (email: string, otp: string, name: string, password: string) => Promise<void>
  logout: () => Promise<void>
  sendOTP: (email: string) => Promise<{ success: boolean; message: string; otp?: string }>
  isAuthenticated: boolean
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState<User | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {  
    fetch("/api/auth/me", { credentials: 'include' }) 
      .then(async (resp) => {
        if (resp.ok) {
          const data = await resp.json()
          setUser(data.user)
        } else {
          setUser(null)
        }
      })
      .catch(() => setUser(null))
      .finally(() => setLoading(false))
  }, [])

  const loginWithPassword = async (identifier: string, password: string) => {
    const response = await fetch("/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ identifier, password }),
    })
    const data = await response.json()
    if (!response.ok) {
      if (response.status === 403 && data.requiresVerification) {
        return { requiresVerification: true, email: data.email }
      }
      throw new Error(data.error || "Failed to login")
    }
    setUser(data.user)
    return {}
  }

  const registerWithPassword = async (name: string, identifier: string, password: string) => {
    const response = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, identifier, password }),
    })
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || "Failed to register")
    }
    if (data.requiresVerification) {
      return { requiresVerification: true, email: data.email }
    }
    setUser(data.user)
    return {}
  }

  const loginWithGoogle = async (data: { credential?: string; token?: string; email?: string; name?: string; image?: string }) => {
    if (!THIRD_PARTY_SIGNIN_ENABLED) {
      throw new Error("Service temporarily unavailable")
    }
    const response = await fetch("/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(data),
    })
    const resData = await response.json()
    if (!response.ok) {
      throw new Error(resData.error || "Google Sign-In failed")
    }
    setUser(resData.user)
  }

  const sendOTP = async (email: string) => {
    const response = await fetch("/api/auth/send-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    })
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || "Failed to send OTP")
    }
    return data
  }

  const login = async (email: string, otp: string, name?: string) => {
    const response = await fetch("/api/auth/verify-otp", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, otp, name }),
    })
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || "Failed to verify OTP")
    }
    setUser(data.user)
    return { requiresPasswordSetup: data.requiresPasswordSetup === true }
  }

  const register = async (email: string, otp: string, name: string, password: string) => {
    const response = await fetch("/api/auth/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, otp, name, password }),
    })
    const data = await response.json()
    if (!response.ok) {
      throw new Error(data.error || "Failed to register")
    }
    setUser(data.user)
  }

  const logout = async () => {
    await fetch("/api/auth/logout", { method: "POST" })
    setUser(null)
    setLoading(false)
  }

  return (
    <AuthContext.Provider
      value={{
        user,
        loading,
        loginWithPassword,
        registerWithPassword,
        loginWithGoogle,
        login,
        register,
        logout,
        sendOTP,
        isAuthenticated: !!user,
      }}
    >
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error("useAuth must be used within an AuthProvider")
  }
  return context
}
