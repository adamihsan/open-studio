// Owner: agent E. All X (Twitter) reads go through `XReader`.
//
//   - XApiReader: X API v2 with X_BEARER_TOKEN (app-only). GET /2/tweets?ids=… (≤100 per call),
//     tweet.fields=public_metrics,author_id,created_at, expansions=author_id, user.fields=username.
//   - DevStubReader: ONLY in local mode, when X_PROVIDER=stub or X_BEARER_TOKEN is missing. Returns plausible,
//     deterministic tweet data for any tweet id: author = the handle in the tweet URL, created_at from
//     the snowflake id, metrics that grow with time (so every poll drifts upward).
import "@tanstack/react-start/server-only"
import { keccak256, toHex } from "viem"
import { CHAIN_ENV } from "@/lib/chain"
import { serverEnv } from "@/server/env"
import { liveEnv } from "./config.server"
import { snowflakeTime } from "./lib"

export interface TweetMetrics {
  /** null when X does not report impressions for this tweet (ranked as "views unavailable"). */
  views: number | null
  likes: number
  reposts: number
  replies: number
}

export interface Tweet {
  id: string
  authorId: string
  /** Lowercase username. */
  authorHandle: string
  text: string
  createdAt: Date
  metrics: TweetMetrics
}

export interface TweetRef {
  id: string
  /** Handle as it appears in the URL / on-chain entry (only the dev stub uses it). */
  handle?: string
  /** Dev stub only: text the stub pretends the tweet contains (e.g. the verification code). */
  stubText?: string
}

export interface XReader {
  kind: "x_api" | "dev_stub"
  /** Map of tweet id -> tweet, or null when the tweet is unavailable (deleted, protected, not found). */
  getTweets: (refs: ReadonlyArray<TweetRef>) => Promise<Map<string, Tweet | null>>
}

export class XApiError extends Error {
  constructor(
    message: string,
    public status?: number
  ) {
    super(message)
    this.name = "XApiError"
  }
}

const X_API = "https://api.x.com/2"

interface XApiTweetsResponse {
  data?: Array<{
    id: string
    text: string
    author_id?: string
    created_at?: string
    public_metrics?: {
      retweet_count?: number
      reply_count?: number
      like_count?: number
      quote_count?: number
      impression_count?: number
    }
  }>
  includes?: { users?: Array<{ id: string; username: string }> }
  errors?: Array<{ resource_id?: string; value?: string; title?: string; detail?: string }>
}

class XApiReader implements XReader {
  kind = "x_api" as const
  constructor(readonly token: string) {}

  async getTweets(refs: ReadonlyArray<TweetRef>) {
    const out = new Map<string, Tweet | null>()
    const ids = [...new Set(refs.map((r) => r.id))]
    for (let i = 0; i < ids.length; i += 100) {
      const batch = ids.slice(i, i + 100)
      const url = new URL(`${X_API}/tweets`)
      url.searchParams.set("ids", batch.join(","))
      url.searchParams.set("tweet.fields", "public_metrics,author_id,created_at")
      url.searchParams.set("expansions", "author_id")
      url.searchParams.set("user.fields", "username")
      const res = await fetch(url, {
        headers: { authorization: `Bearer ${this.token}` },
        signal: AbortSignal.timeout(15_000),
      })
      if (res.status === 429) throw new XApiError("X API rate limit reached; try again later", 429)
      if (!res.ok) {
        const body = await res.text().catch(() => "")
        throw new XApiError(`X API ${res.status}: ${body.slice(0, 200)}`, res.status)
      }
      const json = (await res.json()) as XApiTweetsResponse
      const users = new Map((json.includes?.users ?? []).map((u) => [u.id, u.username]))
      for (const t of json.data ?? []) {
        const pm = t.public_metrics ?? {}
        out.set(t.id, {
          id: t.id,
          authorId: t.author_id ?? "",
          authorHandle: (users.get(t.author_id ?? "") ?? "").toLowerCase(),
          text: t.text,
          createdAt: t.created_at ? new Date(t.created_at) : (snowflakeTime(t.id) ?? new Date(0)),
          metrics: {
            views: typeof pm.impression_count === "number" ? pm.impression_count : null,
            likes: pm.like_count ?? 0,
            reposts: (pm.retweet_count ?? 0) + (pm.quote_count ?? 0),
            replies: pm.reply_count ?? 0,
          },
        })
      }
      for (const id of batch) if (!out.has(id)) out.set(id, null)
    }
    return out
  }
}

/** Deterministic id for a handle (dev stub): keccak(handle) truncated to 60 bits. */
export function stubXId(handle: string): string {
  const h = BigInt(keccak256(toHex(handle.toLowerCase())))
  return ((h >> 196n) + 1_000_000n).toString()
}

class DevStubReader implements XReader {
  kind = "dev_stub" as const

  async getTweets(refs: ReadonlyArray<TweetRef>) {
    const out = new Map<string, Tweet | null>()
    for (const r of refs) {
      const handle = (r.handle ?? "stub_user").toLowerCase()
      // Tweet ids ending in "000" simulate a deleted tweet.
      if (r.id.endsWith("000")) {
        out.set(r.id, null)
        continue
      }
      const createdAt = snowflakeTime(r.id) ?? new Date()
      const seed = Number(BigInt(keccak256(toHex(r.id))) % 1000n)
      const minutes = Math.max(0, (Date.now() - createdAt.getTime()) / 60_000)
      const views = Math.floor(40 + seed * 3 + minutes * (8 + (seed % 23)))
      out.set(r.id, {
        id: r.id,
        authorId: stubXId(handle),
        authorHandle: handle,
        text: r.stubText ?? `Dev stub tweet ${r.id} by @${handle}`,
        createdAt,
        metrics: {
          views,
          likes: Math.floor(views * (0.03 + (seed % 7) / 100)),
          reposts: Math.floor(views * (0.004 + (seed % 5) / 1000)),
          replies: Math.floor(views * 0.006),
        },
      })
    }
    return out
  }
}

const stubReader = new DevStubReader()
let apiReader: XApiReader | undefined

/** The active reader, or null when X reads are not possible (no token outside local mode). */
export function getXReader(): XReader | null {
  // X_PROVIDER=stub forces the dev stub (local only); X_PROVIDER=x forces the real API.
  const pref = liveEnv("X_PROVIDER")?.toLowerCase()
  const token = serverEnv().X_BEARER_TOKEN
  if (pref === "stub" && CHAIN_ENV === "local") return stubReader
  if (token) {
    if (apiReader?.token !== token) apiReader = new XApiReader(token)
    return apiReader
  }
  if (CHAIN_ENV === "local" && pref !== "x") return stubReader
  return null
}

export function xReaderKind(): "x_api" | "dev_stub" | "none" {
  return getXReader()?.kind ?? "none"
}

export function requireXReader(): XReader {
  const r = getXReader()
  if (!r) throw new Error("X API is not configured (set X_BEARER_TOKEN)")
  return r
}
