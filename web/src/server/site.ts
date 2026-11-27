/**
 * Server-only: the public origin for canonical links, Open Graph tags, the sitemap and
 * robots.txt. Unlike `requestOrigin()` (media URLs), this never answers with a local address
 * in production: a missing or local PUBLIC_BASE_URL falls back to PRODUCTION_ORIGIN.
 */
import "@tanstack/react-start/server-only"
import { getRequest } from "@tanstack/react-start/server"
import { serverEnv } from "@/server/env"

/** The one place the production domain is written down (fallback only; PUBLIC_BASE_URL wins). */
const PRODUCTION_ORIGIN = "https://openstudio.fans"

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]", "0.0.0.0"])

function originOf(value: string): URL | null {
  try {
    return new URL(value)
  } catch {
    return null
  }
}

export function siteOrigin(): string {
  const env = serverEnv()
  const configured = env.PUBLIC_BASE_URL ? originOf(env.PUBLIC_BASE_URL) : null
  if (env.isProd) {
    if (configured && !LOCAL_HOSTS.has(configured.hostname)) {
      return configured.origin
    }
    return PRODUCTION_ORIGIN
  }
  if (configured) return configured.origin
  try {
    return new URL(getRequest().url).origin
  } catch {
    return "http://localhost:3210"
  }
}
