import { randomUUID } from "node:crypto"
import { put } from "@vercel/blob"
import { type NextRequest, NextResponse } from "next/server"
import { resolveRequestActor } from "@/lib/auth/privileged-session"
import { limitUploadByIp, limitUploadByUser } from "@/lib/upload-rate-limit"

export const runtime = "nodejs"

const MAX_UPLOAD_BYTES = 5 * 1024 * 1024
const COMPRESSION_THRESHOLD_BYTES = 1024 * 1024

type ImageType = {
  mime: string
  format: "jpeg" | "png" | "webp" | "gif"
  extension: string
}

const JPEG: ImageType = { mime: "image/jpeg", format: "jpeg", extension: "jpg" }
const PNG: ImageType = { mime: "image/png", format: "png", extension: "png" }
const WEBP: ImageType = { mime: "image/webp", format: "webp", extension: "webp" }
const GIF: ImageType = { mime: "image/gif", format: "gif", extension: "gif" }
const ALLOWED_TYPES = new Set([JPEG.mime, PNG.mime, WEBP.mime, GIF.mime])

function reply(body: Record<string, unknown>, status = 200, headers: Record<string, string> = {}) {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...headers },
  })
}

function tooManyRequests(retryAfter: number) {
  return reply(
    { error: "Too many uploads. Please try again later." },
    429,
    { "Retry-After": String(retryAfter) },
  )
}

function unsupported() {
  return reply({ error: "Only JPEG, PNG, WebP and GIF images are supported." }, 415)
}

function tooLarge() {
  return reply({ error: "Image must be 5MB or smaller." }, 413)
}

function detectImageType(buffer: Buffer): ImageType | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return JPEG
  }
  if (
    buffer.length >= 8 &&
    buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  ) {
    return PNG
  }
  if (buffer.length >= 6) {
    const signature = buffer.toString("ascii", 0, 6)
    if (signature === "GIF87a" || signature === "GIF89a") return GIF
  }
  if (
    buffer.length >= 12 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    return WEBP
  }
  return null
}

async function readLimitedBody(body: ReadableStream<Uint8Array>): Promise<Buffer | null> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > MAX_UPLOAD_BYTES) {
        await reader.cancel().catch(() => undefined)
        return null
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

export async function POST(request: NextRequest) {
  try {
    const ipRetry = limitUploadByIp(request)
    if (ipRetry) return tooManyRequests(ipRetry)

    let actor = null
    try {
      actor = await resolveRequestActor(request)
    } catch {
      actor = null
    }
    if (!actor) {
      return reply({ error: "Not authenticated" }, 401)
    }

    const userRetry = limitUploadByUser(actor.userId)
    if (userRetry) return tooManyRequests(userRetry)

    const declaredType = (request.headers.get("content-type") || "").split(";")[0].trim().toLowerCase()
    if (!ALLOWED_TYPES.has(declaredType)) {
      return unsupported()
    }

    if (!request.body) {
      return reply({ error: "No file provided" }, 400)
    }

    const contentLength = request.headers.get("content-length")
    if (contentLength !== null) {
      if (!/^\d+$/.test(contentLength.trim())) {
        return reply({ error: "Invalid request" }, 400)
      }
      if (Number(contentLength) > MAX_UPLOAD_BYTES) {
        return tooLarge()
      }
    }

    const buffer = await readLimitedBody(request.body as ReadableStream<Uint8Array>)
    if (!buffer) return tooLarge()
    if (buffer.length === 0) {
      return reply({ error: "No file provided" }, 400)
    }

    const detected = detectImageType(buffer)
    if (!detected || detected.mime !== declaredType) {
      return unsupported()
    }

    const token = process.env.BLOB_READ_WRITE_TOKEN
    if (!token) {
      return reply({ error: "Image upload unavailable" }, 500)
    }

    const sharp = (await import("sharp")).default
    let width: number | undefined
    try {
      const metadata = await sharp(buffer).metadata()
      if (metadata.format !== detected.format || !metadata.width || !metadata.height) {
        return unsupported()
      }
      width = metadata.width
      // Decode the image to confirm that its content is readable.
      await sharp(buffer, { animated: true }).stats()
    } catch {
      return unsupported()
    }

    let finalBuffer: Buffer = buffer
    let finalType = detected

    if (buffer.length > COMPRESSION_THRESHOLD_BYTES) {
      try {
        let quality = 80
        let compressed: Buffer
        do {
          let instance = sharp(buffer)
          if (width && width > 1920) {
            instance = instance.resize(1920, null, { withoutEnlargement: true, fit: "inside" })
          }
          compressed = await instance.webp({ quality, effort: 6 }).toBuffer()
          quality -= 10
        } while (compressed.length > COMPRESSION_THRESHOLD_BYTES && quality >= 20)

        if (compressed.length > COMPRESSION_THRESHOLD_BYTES) {
          compressed = await sharp(buffer)
            .resize(1280, null, { withoutEnlargement: true, fit: "inside" })
            .webp({ quality: 70, effort: 6 })
            .toBuffer()
        }

        if (compressed.length < buffer.length) {
          finalBuffer = compressed
          finalType = WEBP
        }
      } catch {
        console.error("Image compression failed; storing the verified original")
      }
    }

    const pathname = `uploads/${actor.userId}/${randomUUID()}.${finalType.extension}`
    const blob = await put(pathname, finalBuffer, {
      access: "public",
      token,
      contentType: finalType.mime,
      addRandomSuffix: false,
      allowOverwrite: false,
    })

    return reply({ url: blob.url })
  } catch {
    console.error("Error uploading file")
    return reply({ error: "Failed to upload file" }, 500)
  }
}
