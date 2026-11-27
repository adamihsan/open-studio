/**
 * Media storage. SERVER-ONLY despite living in lib/ (web server + worker).
 *
 *   const url = await storage().put("generations/<id>.png", bytes, "image/png")
 *   // -> "/media/generations/<id>.png" (or absolute if PUBLIC_BASE_URL is set)
 *
 * Keys are slash-separated relative paths ([a-zA-Z0-9._-] segments). If the key has no
 * extension one is appended from the content type. Keys should be unique (e.g. include a
 * uuid or content hash): files are served with immutable caching.
 *
 * Swap the driver for S3/R2 by implementing `Storage` and returning it from `storage()`.
 */
import "@tanstack/react-start/server-only"
import { mkdir, readFile, stat, writeFile, rename } from "node:fs/promises"
import path from "node:path"
import { serverEnv } from "@/server/env"

export interface Storage {
  /** Stores bytes under `key`; returns the public URL. Overwrites an existing key. */
  put: (key: string, bytes: Uint8Array, contentType: string) => Promise<string>
  /** Public URL for a key (no existence check). */
  url: (key: string) => string
}

const EXT_BY_TYPE: Record<string, string> = {
  "image/png": ".png",
  "image/jpeg": ".jpg",
  "image/webp": ".webp",
  "image/gif": ".gif",
  "image/svg+xml": ".svg",
  "image/avif": ".avif",
  "video/mp4": ".mp4",
  "video/webm": ".webm",
  "audio/mpeg": ".mp3",
  "application/json": ".json",
  "text/plain": ".txt",
}

const TYPE_BY_EXT: Record<string, string> = Object.fromEntries(
  Object.entries(EXT_BY_TYPE).map(([t, e]) => [e, t])
)
TYPE_BY_EXT[".jpeg"] = "image/jpeg"

const SEGMENT = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/

/** Validates and normalizes a storage key; throws on traversal / odd characters. */
export function normalizeKey(key: string, contentType?: string): string {
  const segments = key.replace(/^\/+/, "").split("/")
  if (
    segments.length === 0 ||
    segments.some((s) => !SEGMENT.test(s) || s.includes(".."))
  ) {
    throw new Error(`Invalid storage key: ${key}`)
  }
  let normalized = segments.join("/")
  if (contentType && !path.extname(normalized)) {
    normalized += EXT_BY_TYPE[contentType.split(";")[0].trim()] ?? ""
  }
  return normalized
}

export function contentTypeForKey(key: string): string {
  return (
    TYPE_BY_EXT[path.extname(key).toLowerCase()] ?? "application/octet-stream"
  )
}

class LocalDiskStorage implements Storage {
  constructor(
    private root: string,
    private baseUrl: string
  ) {}

  async put(
    key: string,
    bytes: Uint8Array,
    contentType: string
  ): Promise<string> {
    const k = normalizeKey(key, contentType)
    const file = path.join(this.root, k)
    await mkdir(path.dirname(file), { recursive: true })
    const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
    await writeFile(tmp, bytes)
    await rename(tmp, file) // atomic publish
    return this.url(k)
  }

  url(key: string): string {
    return `${this.baseUrl}/media/${normalizeKey(key)}`
  }
}

let _storage: Storage | undefined
export function storage(): Storage {
  if (!_storage) {
    const env = serverEnv()
    _storage = new LocalDiskStorage(
      env.MEDIA_DIR,
      (env.PUBLIC_BASE_URL ?? "").replace(/\/$/, "")
    )
  }
  return _storage
}

/** Used by the /media/$ route. Returns null when missing or the key is invalid. */
export async function readLocalMedia(key: string): Promise<{
  body: Uint8Array<ArrayBuffer>
  contentType: string
  size: number
} | null> {
  let k: string
  try {
    k = normalizeKey(key)
  } catch {
    return null
  }
  const file = path.join(serverEnv().MEDIA_DIR, k)
  try {
    const s = await stat(file)
    if (!s.isFile()) return null
    const buf = await readFile(file)
    return {
      body: new Uint8Array(buf),
      contentType: contentTypeForKey(k),
      size: s.size,
    }
  } catch {
    return null
  }
}
