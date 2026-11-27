/**
 * Generation providers (server-only): OpenRouter (real) and a mock (no network, no spend).
 *
 * The mock is used when OPENROUTER_API_KEY is missing or GENERATION_PROVIDER=mock. It returns
 * SVG artwork built from the first reference image (video: an animated SVG), honours the
 * prompt tokens "[fail]" (image/still step fails) and "[fail-video]" (the video job fails),
 * so refunds can be exercised without spending.
 *
 * OpenRouter shapes (verified against the docs, Nov 2026):
 *   POST /api/v1/images  { model, prompt, resolution?, aspect_ratio, response_format: "url",
 *                          input_references: [{ type: "image_url", image_url: { url } }] }
 *     -> { data: [{ url, media_type }], expires_at, usage: { cost } }   (url: signed, 24 h)
 *   POST /api/v1/videos  { model, prompt, duration, resolution, aspect_ratio,
 *                          frame_images: [{ type: "image_url", image_url: { url }, frame_type: "first_frame" }] }
 *     -> 202 { id, polling_url, status: "pending" }
 *   GET  polling_url     -> { status: pending|in_progress|completed|failed|cancelled|expired,
 *                             unsigned_urls: [...], usage: { cost }, error }
 *   GET  unsigned_urls[0] (Authorization header) -> video bytes
 */
import "@tanstack/react-start/server-only"
import { serverEnv } from "@/server/env"
import { readLocalMedia } from "@/lib/storage"

const OPENROUTER = "https://openrouter.ai/api/v1"
const MAX_REFERENCE_BYTES = 8 * 1024 * 1024

export type ProviderName = "openrouter" | "mock"

export interface ImageRequest {
  model: string
  prompt: string
  aspectRatio: string
  /** data: URLs (or public https URLs). */
  references: ReadonlyArray<string>
  /** Render quality, sent only to models that accept it. */
  quality?: "low" | "medium" | "high"
}

export interface ImageResult {
  bytes: Uint8Array
  contentType: string
  /** Provider-hosted signed URL (OpenRouter: valid 24 h), usable as a video first frame. */
  remoteUrl: string | null
  costUsd: number | null
}

export interface VideoRequest {
  model: string
  prompt: string
  aspectRatio: string
  duration: number
  resolution: string
  /** First frame (signed https URL or data: URL). */
  firstFrameUrl: string
}

export interface VideoJob {
  jobId: string
  pollingUrl: string
}

export type VideoPoll =
  | { status: "pending" }
  | { status: "completed"; contentUrls: Array<string>; costUsd: number | null }
  | { status: "failed"; error: string }

export interface GenerationProvider {
  name: ProviderName
  generateImage: (req: ImageRequest) => Promise<ImageResult>
  submitVideo: (req: VideoRequest) => Promise<VideoJob>
  pollVideo: (job: VideoJob) => Promise<VideoPoll>
  downloadVideo: (
    job: VideoJob,
    contentUrl: string,
    /** Context for the mock (the real provider ignores it). */
    hint?: { prompt: string; aspectRatio: string; firstFrame?: string }
  ) => Promise<{ bytes: Uint8Array; contentType: string }>
}

/**
 * Provider error. `retry`: "same" = transient, safe to retry the same call; "fallback" = this
 * model rejected the request, try the next model; "never" = do not retry (policy, billing,
 * or a submit that may already have started upstream).
 */
export class ProviderError extends Error {
  constructor(
    message: string,
    public retry: "same" | "fallback" | "never",
    public status?: number,
    /** Short user-facing reason. */
    public userMessage = "The generation failed."
  ) {
    super(message)
    this.name = "ProviderError"
  }
}

// ------------------------------------------------------------------ selection

export function activeProviderName(): ProviderName {
  if (serverEnv().GENERATION_PROVIDER === "mock") return "mock"
  return serverEnv().OPENROUTER_API_KEY ? "openrouter" : "mock"
}

export function getProvider(name: ProviderName = activeProviderName()) {
  return name === "openrouter" ? openRouterProvider() : mockProvider
}

// ------------------------------------------------------------------ references

/**
 * Storage key when a URL points at our own /media route: relative, PUBLIC_BASE_URL, or a
 * localhost origin (the dev server stores absolute http://localhost:3210/media/... URLs).
 */
function localMediaKey(mediaUrl: string, base: string): string | null {
  if (mediaUrl.startsWith("/media/")) return mediaUrl.slice("/media/".length)
  if (base && mediaUrl.startsWith(`${base}/media/`))
    return mediaUrl.slice(`${base}/media/`.length)
  try {
    const u = new URL(mediaUrl)
    if (
      ["localhost", "127.0.0.1", "[::1]"].includes(u.hostname) &&
      u.pathname.startsWith("/media/")
    )
      return u.pathname.slice("/media/".length)
  } catch {
    // not a URL
  }
  return null
}

/** Loads a character variant as a data: URL (local media is not publicly reachable). */
export async function loadReferenceAsDataUrl(
  mediaUrl: string
): Promise<string> {
  if (mediaUrl.startsWith("data:")) return mediaUrl
  let bytes: Uint8Array
  let contentType: string
  const base = (serverEnv().PUBLIC_BASE_URL ?? "").replace(/\/$/, "")
  const local = localMediaKey(mediaUrl, base)
  if (local !== null) {
    const file = await readLocalMedia(decodeURIComponent(local.split("?")[0]))
    if (!file)
      throw new ProviderError(
        `Reference not found: ${mediaUrl}`,
        "never",
        undefined,
        "A reference image is missing."
      )
    bytes = file.body
    contentType = file.contentType
  } else {
    const url = mediaUrl.startsWith("ipfs://")
      ? `https://ipfs.io/ipfs/${mediaUrl.slice("ipfs://".length)}`
      : mediaUrl
    if (!/^https?:\/\//.test(url))
      throw new ProviderError(
        `Unsupported reference URL: ${mediaUrl}`,
        "never",
        undefined,
        "A reference image could not be loaded."
      )
    const res = await fetch(url, { signal: AbortSignal.timeout(20_000) })
    if (!res.ok)
      throw new ProviderError(
        `Reference fetch ${res.status}: ${url}`,
        "same",
        undefined,
        "A reference image could not be loaded."
      )
    bytes = new Uint8Array(await res.arrayBuffer())
    contentType = res.headers.get("content-type")?.split(";")[0] ?? "image/png"
  }
  if (!contentType.startsWith("image/") || contentType === "image/svg+xml")
    throw new ProviderError(
      `Reference is not a raster image (${contentType})`,
      "never",
      undefined,
      "Reference images must be PNG, JPEG or WebP."
    )
  if (bytes.byteLength > MAX_REFERENCE_BYTES)
    throw new ProviderError(
      `Reference too large (${bytes.byteLength} bytes)`,
      "never",
      undefined,
      "A reference image is too large (max 8 MB)."
    )
  return `data:${contentType};base64,${Buffer.from(bytes).toString("base64")}`
}

// ------------------------------------------------------------------ OpenRouter

/** Models that accept the normalized `resolution` tier. */
const SUPPORTS_RESOLUTION = new Set([
  "black-forest-labs/flux-3-image-klein",
  "bytedance-seed/seedream-5-0-flash",
])

/** Models that accept the `quality` parameter. */
const SUPPORTS_QUALITY = new Set([
  "openai/gpt-image-2.6-flare",
  "openai/gpt-5.4-image-2",
])

function classify(
  status: number,
  body: string,
  stage: "image" | "submit" | "poll"
) {
  const msg = `OpenRouter ${stage} ${status}: ${body.slice(0, 500)}`
  if (status === 402 || status === 403)
    return new ProviderError(
      msg,
      "never",
      status,
      "Generation is temporarily unavailable (provider budget)."
    )
  if (status === 429)
    return new ProviderError(
      msg,
      "same",
      status,
      "The provider is busy. Try again shortly."
    )
  if (status >= 500) {
    // A 5xx on a video submit may still have started a billable job upstream: never blind-retry.
    return stage === "submit"
      ? new ProviderError(
          msg,
          "never",
          status,
          "The video provider failed to start the job."
        )
      : new ProviderError(msg, "same", status, "The provider had an error.")
  }
  if (/moderat|policy|safety|nsfw|flagged/i.test(body))
    return new ProviderError(
      msg,
      "never",
      status,
      "The prompt or references were rejected by the provider's content policy."
    )
  return new ProviderError(
    msg,
    "fallback",
    status,
    "The model rejected this request."
  )
}

function openRouterProvider(): GenerationProvider {
  const key = serverEnv().OPENROUTER_API_KEY
  if (!key) throw new Error("OPENROUTER_API_KEY is not configured")
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
    "X-Title": "Open Studio Protocol",
  }

  async function fetchJson(
    url: string,
    init: RequestInit,
    stage: "image" | "submit" | "poll",
    timeoutMs: number
  ) {
    let res: Response
    try {
      res = await fetch(url, {
        ...init,
        signal: AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      const m = err instanceof Error ? err.message : String(err)
      // Network failure on submit: we cannot know if the job started.
      throw new ProviderError(
        `OpenRouter ${stage} network error: ${m}`,
        stage === "submit" ? "never" : "same",
        undefined,
        "Could not reach the provider."
      )
    }
    const text = await res.text()
    if (!res.ok) throw classify(res.status, text, stage)
    try {
      return JSON.parse(text) as Record<string, unknown>
    } catch {
      throw new ProviderError(`OpenRouter ${stage}: invalid JSON`, "same")
    }
  }

  return {
    name: "openrouter",
    async generateImage(req) {
      const body: Record<string, unknown> = {
        model: req.model,
        prompt: req.prompt,
        aspect_ratio: req.aspectRatio,
        response_format: "url",
        n: 1,
      }
      if (SUPPORTS_RESOLUTION.has(req.model)) body.resolution = "1K"
      if (req.quality && SUPPORTS_QUALITY.has(req.model))
        body.quality = req.quality
      if (req.references.length) {
        body.input_references = req.references.map((url) => ({
          type: "image_url",
          image_url: { url },
        }))
      }
      const json = await fetchJson(
        `${OPENROUTER}/images`,
        { method: "POST", headers, body: JSON.stringify(body) },
        "image",
        180_000
      )
      const data = (
        json.data as
          | Array<{ url?: string; b64_json?: string; media_type?: string }>
          | undefined
      )?.[0]
      const usage = json.usage as { cost?: number } | undefined
      const costUsd = typeof usage?.cost === "number" ? usage.cost : null
      if (!data)
        throw new ProviderError("OpenRouter image: empty data", "fallback")
      let bytes: Uint8Array
      let contentType = data.media_type ?? "image/png"
      // data.url is an openrouter.ai/api/v1/images/media/... link that 302-redirects to a
      // signed storage URL. Video providers may not follow redirects, so keep the final URL.
      let remoteUrl: string | null = data.url ?? null
      if (data.b64_json) {
        bytes = new Uint8Array(Buffer.from(data.b64_json, "base64"))
      } else if (data.url) {
        const res = await fetch(data.url, {
          signal: AbortSignal.timeout(60_000),
        })
        if (!res.ok)
          throw new ProviderError(
            `Image download ${res.status}`,
            "never",
            res.status,
            "The image could not be downloaded."
          )
        bytes = new Uint8Array(await res.arrayBuffer())
        if (res.url) remoteUrl = res.url
        contentType =
          data.media_type ??
          res.headers.get("content-type")?.split(";")[0] ??
          "image/png"
      } else {
        throw new ProviderError(
          "OpenRouter image: no url or b64_json",
          "fallback"
        )
      }
      return { bytes, contentType, remoteUrl, costUsd }
    },

    async submitVideo(req) {
      const body = {
        model: req.model,
        prompt: req.prompt,
        duration: req.duration,
        resolution: req.resolution,
        aspect_ratio: req.aspectRatio,
        frame_images: [
          {
            type: "image_url",
            image_url: { url: req.firstFrameUrl },
            frame_type: "first_frame",
          },
        ],
      }
      const json = await fetchJson(
        `${OPENROUTER}/videos`,
        { method: "POST", headers, body: JSON.stringify(body) },
        "submit",
        60_000
      )
      const id = json.id as string | undefined
      if (!id)
        throw new ProviderError(
          `OpenRouter submit: no job id (${JSON.stringify(json).slice(0, 300)})`,
          "never"
        )
      return {
        jobId: id,
        pollingUrl:
          (json.polling_url as string | undefined) ??
          `${OPENROUTER}/videos/${id}`,
      }
    },

    async pollVideo(job) {
      const json = await fetchJson(job.pollingUrl, { headers }, "poll", 30_000)
      const status = json.status as string
      if (status === "completed") {
        const urls = (json.unsigned_urls as Array<string> | undefined) ?? []
        const usage = json.usage as { cost?: number } | undefined
        if (!urls.length)
          return { status: "failed", error: "Completed without output" }
        return {
          status: "completed",
          contentUrls: urls,
          costUsd: typeof usage?.cost === "number" ? usage.cost : null,
        }
      }
      if (
        status === "failed" ||
        status === "cancelled" ||
        status === "expired"
      ) {
        const e = json.error
        return {
          status: "failed",
          error:
            `${status}: ${typeof e === "string" ? e : JSON.stringify(e ?? "")}`.slice(
              0,
              500
            ),
        }
      }
      return { status: "pending" }
    },

    async downloadVideo(_job, contentUrl) {
      const res = await fetch(contentUrl, {
        headers: { Authorization: headers.Authorization },
        signal: AbortSignal.timeout(120_000),
      })
      if (!res.ok)
        throw new ProviderError(
          `Video download ${res.status}`,
          "same",
          res.status,
          "The video could not be downloaded."
        )
      return {
        bytes: new Uint8Array(await res.arrayBuffer()),
        contentType:
          res.headers.get("content-type")?.split(";")[0] ?? "video/mp4",
      }
    },
  }
}

// ------------------------------------------------------------------ mock

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

function hash(s: string) {
  let h = 2166136261
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function escapeXml(s: string) {
  return s.replace(/[<>&"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

function dims(aspectRatio: string): [number, number] {
  const [w, h] = aspectRatio.split(":").map(Number)
  if (!w || !h) return [1024, 1024]
  return w >= h
    ? [1024, Math.round((1024 * h) / w)]
    : [Math.round((1024 * w) / h), 1024]
}

function mockSvg(req: {
  prompt: string
  aspectRatio: string
  reference?: string
  animate: boolean
}) {
  const [w, h] = dims(req.aspectRatio)
  const seed = hash(req.prompt)
  const hue = seed % 360
  const hue2 = (hue + 60) % 360
  const caption = escapeXml(req.prompt.split("\n")[0].slice(0, 70))
  const ref =
    req.reference && req.reference.length < 2_500_000 ? req.reference : null
  const pan = req.animate
    ? `<animateTransform attributeName="transform" type="scale" values="1;1.12;1" dur="5s" repeatCount="indefinite" additive="sum"/>`
    : ""
  const glow = req.animate
    ? `<animate attributeName="opacity" values="0.35;0.6;0.35" dur="3s" repeatCount="indefinite"/>`
    : ""
  return `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">
<defs>
<linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="oklch(0.7 0.15 ${hue})"/><stop offset="1" stop-color="oklch(0.45 0.18 ${hue2})"/></linearGradient>
<linearGradient id="fade" x1="0" y1="0" x2="0" y2="1"><stop offset="0.55" stop-color="#000" stop-opacity="0"/><stop offset="1" stop-color="#000" stop-opacity="0.65"/></linearGradient>
</defs>
<rect width="${w}" height="${h}" fill="url(#g)"/>
<g transform-origin="${w / 2} ${h / 2}">${ref ? `<image href="${ref}" x="0" y="0" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/>` : `<circle cx="${w * 0.6}" cy="${h * 0.4}" r="${Math.min(w, h) * 0.28}" fill="#fff" fill-opacity="0.25"/>`}${pan}</g>
<rect width="${w}" height="${h}" fill="oklch(0.6 0.2 ${hue})" opacity="0.35" style="mix-blend-mode:soft-light">${glow}</rect>
<rect width="${w}" height="${h}" fill="url(#fade)"/>
<text x="40" y="${h - 70}" font-family="ui-monospace,monospace" font-size="22" fill="#fff" fill-opacity="0.7">MOCK ${req.animate ? "VIDEO" : "IMAGE"} · ${escapeXml(req.aspectRatio)}</text>
<text x="40" y="${h - 36}" font-family="ui-sans-serif,system-ui,sans-serif" font-size="26" fill="#fff">${caption}</text>
</svg>`
}

const mockJobs = new Map<string, { req: VideoRequest; at: number }>()

const mockProvider: GenerationProvider = {
  name: "mock",
  async generateImage(req) {
    await sleep(1200 + (hash(req.prompt) % 1500))
    if (req.prompt.includes("[fail]"))
      throw new ProviderError(
        "Mock failure requested by prompt",
        "never",
        undefined,
        "Mock provider: forced failure."
      )
    const svg = mockSvg({
      prompt: req.prompt,
      aspectRatio: req.aspectRatio,
      reference: req.references[0],
      animate: false,
    })
    return {
      bytes: new TextEncoder().encode(svg),
      contentType: "image/svg+xml",
      remoteUrl: null,
      costUsd: 0,
    }
  },
  async submitVideo(req) {
    await sleep(300)
    const fail = req.prompt.includes("[fail-video]") ? "fail" : ""
    const jobId = `mock${fail}_${Date.now()}_${hash(req.prompt + Math.random())}`
    mockJobs.set(jobId, { req, at: Date.now() })
    return { jobId, pollingUrl: `mock://${jobId}` }
  },
  async pollVideo(job) {
    const ts = Number(job.jobId.split("_")[1] ?? 0)
    if (job.jobId.startsWith("mockfail_"))
      return {
        status: "failed",
        error: "Mock video failure requested by prompt",
      }
    if (Date.now() - ts < 12_000) return { status: "pending" }
    return {
      status: "completed",
      contentUrls: [`mock://${job.jobId}/0`],
      costUsd: 0,
    }
  },
  async downloadVideo(job, _contentUrl, hint) {
    const entry = mockJobs.get(job.jobId)
    const frame = hint?.firstFrame ?? entry?.req.firstFrameUrl
    const svg = mockSvg({
      prompt: hint?.prompt ?? entry?.req.prompt ?? "mock video",
      aspectRatio: hint?.aspectRatio ?? entry?.req.aspectRatio ?? "16:9",
      reference: frame?.startsWith("data:") ? frame : undefined,
      animate: true,
    })
    mockJobs.delete(job.jobId)
    return {
      bytes: new TextEncoder().encode(svg),
      contentType: "image/svg+xml",
    }
  },
}
