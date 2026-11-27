// Owner: agent E. Client-safe helpers and wire types for missions (no server imports).
import type { MetricsSource, MissionKpi } from "@/db/schema/missions"

export type { MetricsSource, MissionKpi }

export const KPIS: ReadonlyArray<MissionKpi> = ["views", "likes", "reposts"]

export const KPI_LABEL: Record<MissionKpi, string> = {
  views: "Most views",
  likes: "Most likes",
  reposts: "Most reposts",
}

export const KPI_UNIT: Record<MissionKpi, string> = {
  views: "views",
  likes: "likes",
  reposts: "reposts",
}

/** Display state: on-chain status + deadline. */
export type MissionPhase = "open" | "awaiting" | "settled" | "cancelled"

export const PHASE_LABEL: Record<MissionPhase, string> = {
  open: "Open",
  awaiting: "Awaiting settlement",
  settled: "Settled",
  cancelled: "Cancelled",
}

export function missionPhase(
  status: string,
  deadline: string | Date,
  now = Date.now()
): MissionPhase {
  if (status === "settled") return "settled"
  if (status === "cancelled") return "cancelled"
  return new Date(deadline).getTime() <= now ? "awaiting" : "open"
}

const TWEET_URL =
  /^https?:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([A-Za-z0-9_]{1,15})\/status(?:es)?\/(\d{1,20})(?:[/?#].*)?$/i

/** Parses an x.com / twitter.com status URL. */
export function parseTweetUrl(
  url: string
): { handle: string; tweetId: string } | null {
  const m = TWEET_URL.exec(url.trim())
  if (!m) return null
  return { handle: m[1].toLowerCase(), tweetId: m[2] }
}

export function tweetUrl(handle: string, tweetId: string) {
  return `https://x.com/${handle}/status/${tweetId}`
}

/** X web intent to compose a post with prefilled text. */
export function tweetIntentUrl(text: string) {
  return `https://x.com/intent/post?text=${encodeURIComponent(text)}`
}

/** X snowflake epoch (ms). Tweet ids encode their creation time. */
export const X_EPOCH_MS = 1288834974657

export function snowflakeTime(id: string): Date | null {
  try {
    const ms = Number(BigInt(id) >> 22n) + X_EPOCH_MS
    if (ms < Date.UTC(2010, 10) || ms > Date.now() + 86_400_000) return null
    return new Date(ms)
  } catch {
    return null
  }
}

/** Dev stub helper: a fresh, plausible tweet id for "now". */
export function makeSnowflake(at = Date.now()): string {
  const rand = BigInt(Math.floor(Math.random() * 2 ** 22))
  return ((BigInt(at - X_EPOCH_MS) << 22n) | rand).toString()
}

export function compactNumber(n: number | null | undefined): string {
  if (n === null || n === undefined) return "—"
  return new Intl.NumberFormat("en-US", {
    notation: n >= 10_000 ? "compact" : "standard",
    maximumFractionDigits: 1,
  }).format(n)
}

/** Default payout split (top 3). With fewer eligible entrants the shares are renormalized. */
export const DEFAULT_SPLIT_BPS = [5000, 3000, 2000] as const

export function proposePayout(
  eligibleCount: number,
  rewardQuote: bigint,
  rewardTokens: bigint,
  split: ReadonlyArray<number> = DEFAULT_SPLIT_BPS
): Array<{ quote: bigint; tokens: bigint }> {
  const n = Math.min(eligibleCount, split.length)
  if (n === 0) return []
  const shares = split.slice(0, n).map(BigInt)
  const total = shares.reduce((a, b) => a + b, 0n)
  const out = shares.map((s) => ({
    quote: (rewardQuote * s) / total,
    tokens: (rewardTokens * s) / total,
  }))
  // Rounding dust goes to the winner.
  const dq = rewardQuote - out.reduce((a, o) => a + o.quote, 0n)
  const dt = rewardTokens - out.reduce((a, o) => a + o.tokens, 0n)
  out[0] = { quote: out[0].quote + dq, tokens: out[0].tokens + dt }
  return out
}

export const QUOTE_SYMBOL = "USD"
