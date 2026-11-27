/**
 * Studio configuration (client-safe: no secrets). Model ids, provider prices, the studio
 * budget rules (who may prompt, daily allowances and caps) and the drop cadence.
 *
 * Funding: every generation is paid at cost from the character's on-chain studio budget
 * (MissionVault.studioBudget: 10% of the raise + 10% of vault tax revenue). Amounts are USD
 * base units (18 decimals) unless the name says `Usd` (a plain number of dollars).
 */
import { parseUnits } from "viem"

export const usd = (v: string) => parseUnits(v, 18)
/** Dollars (float, e.g. a provider's usage.cost) to base units, rounded to 1e-9 USD. */
export const usdFromNumber = (v: number) =>
  parseUnits(Math.max(0, v).toFixed(9), 18)

/** References per generation. */
export const MIN_REFERENCES = 1
export const MAX_REFERENCES = 3
export const MAX_PROMPT_LENGTH = 800

export const ASPECT_RATIOS = [
  "1:1",
  "4:5",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
] as const
export type AspectRatio = (typeof ASPECT_RATIOS)[number]
/** HeyGen / Seedance accept a narrower set; 4:5 is mapped to 3:4 for video. */
export const VIDEO_ASPECT_RATIOS: ReadonlyArray<AspectRatio> = [
  "1:1",
  "16:9",
  "9:16",
  "4:3",
  "3:4",
]

/**
 * Image model tiers: both run GPT Image 2.6 Flare and differ in render quality (low vs medium).
 * `models` is the fallback chain (attempt n uses models[n] or the last); `quality` is only sent
 * to models that accept it. `priceUsd` is the amount reserved from the studio budget, sized for
 * the worst case: Flare measured $0.034 (low) / $0.052 (medium) with one reference image at 4:5,
 * plus about $0.0085 per extra reference, so about $0.051 / $0.07 with three. The charge is the
 * cost the provider reports, which is usually lower, and never more than the reservation.
 */
export const IMAGE_TIERS = {
  fast: {
    label: "Standard",
    description: "GPT Image 2.6 Flare, standard quality. Quick and cheap.",
    models: [
      "openai/gpt-image-2.6-flare",
      "openai/gpt-5.4-image-2",
      "black-forest-labs/flux-3-image-klein",
    ],
    quality: "low",
    priceUsd: 0.055,
  },
  consistent: {
    label: "Detailed",
    description: "GPT Image 2.6 Flare, higher quality. Finer detail, slower.",
    models: [
      "openai/gpt-image-2.6-flare",
      "openai/gpt-5.4-image-2",
      "bytedance-seed/seedream-5-0-flash",
    ],
    quality: "medium",
    priceUsd: 0.08,
  },
} as const
export type ImageTier = keyof typeof IMAGE_TIERS
export const IMAGE_TIER_KEYS = Object.keys(IMAGE_TIERS) as Array<ImageTier>

export const IMAGE_RESOLUTION = "1K"

/** Image-to-video (first frame = the character-consistent still). */
export const VIDEO_CONFIG = {
  models: ["heygen/heygen-video-1", "bytedance/seedance-2.0-mini"],
  duration: 5,
  resolution: "480p",
  /** heygen-video-1 at 480p lists $0.02/s ($0.10 for 5 s); seedance-2.0-mini is token priced. */
  priceUsd: 0.1,
  /** Poll interval and limit for the async video job. */
  pollSeconds: 8,
  maxPolls: 90,
} as const

/** A generation stuck queued/running longer than this is failed and its reservation released. */
export const GENERATION_TIMEOUT_MINUTES = 25

// ------------------------------------------------------------------ pricing (at cost)

/** List price of one generation in USD base units (video = still + animation). */
export function generationPrice(kind: "image" | "video", tier: ImageTier) {
  const still = usdFromNumber(IMAGE_TIERS[tier].priceUsd)
  return kind === "video" ? still + usdFromNumber(VIDEO_CONFIG.priceUsd) : still
}

// ------------------------------------------------------------------ who may prompt

/** Minimum token balance (whole tokens, 18 decimals on-chain) to prompt as a holder. */
export const HOLDER_MIN_TOKENS = 100_000
/**
 * Daily allowance per eligible backer/holder per character (USD): at least 3 standard images
 * (3 × $0.055 = $0.165), or 1 video (a Standard video reserves $0.055 + $0.10 = $0.155, so the
 * allowance must cover that).
 */
export const USER_DAILY_ALLOWANCE_USD = "0.18"
/** The character's creator gets a larger daily allowance (USD). */
export const CREATOR_DAILY_ALLOWANCE_USD = "0.60"

// ------------------------------------------------------------------ daily budget split

/**
 * Daily character spend ≈ budget at the start of the day / RUNWAY_DAYS (never below the floor,
 * never above the budget), split between drops and community prompts. "Start of the day" =
 * spendable now + already spent today, so the cap is stable through the day.
 */
export const BUDGET_RUNWAY_DAYS = 30
export const DAILY_SPEND_FLOOR_USD = "0.50"
export const DROP_SHARE_BPS = 4000
export const COMMUNITY_SHARE_BPS = 10_000 - DROP_SHARE_BPS

// ------------------------------------------------------------------ drops

/**
 * Budget → drop cadence (spendable USD → drops per day). The first row whose `minBudgetUsd`
 * the budget reaches wins. A launch puts at least 600 USD in (10% of the 6,000 USD minimum
 * raise); tax revenue pushes it up, drops and prompts pull it down.
 */
export const DROP_CADENCE: ReadonlyArray<{
  minBudgetUsd: number
  dropsPerDay: number
  /** How many of the day's drops are videos. */
  videosPerDay: number
}> = [
  { minBudgetUsd: 10_000, dropsPerDay: 8, videosPerDay: 2 },
  { minBudgetUsd: 3_000, dropsPerDay: 6, videosPerDay: 1 },
  { minBudgetUsd: 1_500, dropsPerDay: 4, videosPerDay: 1 },
  { minBudgetUsd: 500, dropsPerDay: 3, videosPerDay: 1 },
  { minBudgetUsd: 100, dropsPerDay: 2, videosPerDay: 0 },
  { minBudgetUsd: 5, dropsPerDay: 1, videosPerDay: 0 },
]

export function dropCadence(budgetUsd: number) {
  return (
    DROP_CADENCE.find((r) => budgetUsd >= r.minBudgetUsd) ?? {
      minBudgetUsd: 0,
      dropsPerDay: 0,
      videosPerDay: 0,
    }
  )
}

/** Drops use the standard tier: it holds the character well at a fraction of the cost. */
export const DROP_TIER: ImageTier = "fast"
export const DROP_ASPECTS: ReadonlyArray<AspectRatio> = [
  "1:1",
  "4:5",
  "9:16",
  "16:9",
]
/** Manual "Run a drop now" per character per UTC day (creator; admins are not limited). */
export const MAX_MANUAL_DROPS_PER_DAY = 5

/**
 * Drop director: Claude Sonnet on OpenRouter chat completions writes the scene prompt and the
 * suggested X caption in ONE small call per drop (short system prompt, capped output, JSON).
 * Id and price from OpenRouter's live model list on 2026-11-27:
 *   anthropic/claude-sonnet-5.5   $2.00 / $10.00 per M tokens (in/out), structured outputs
 * (fallback: anthropic/claude-sonnet-5, same price). Override the model with the server env var
 * DROP_DIRECTOR_MODEL. A call is ~700 tokens in / ~150 out (≈ $0.003); `reserveUsd` is held
 * from the budget for it and the reported usage.cost is what the drop is charged.
 */
export const DIRECTOR_CONFIG = {
  models: ["anthropic/claude-sonnet-5.5", "anthropic/claude-sonnet-5"],
  /** USD per million tokens (in/out) for the default models, used when usage.cost is not reported. */
  priceInPerM: 2,
  priceOutPerM: 10,
  maxTokens: 350,
  temperature: 0.9,
  reserveUsd: 0.01,
} as const
export const MAX_CAPTION_LENGTH = 240
export const MAX_DIRECTION_LENGTH = 1000

// ------------------------------------------------------------------ settlement

/** The worker draws a character's confirmed, undrawn spend once it reaches this (USD). */
export const SETTLE_MIN_USD = "0.02"

// ------------------------------------------------------------------ helpers

/** Next UTC midnight (daily allowances and caps reset then). */
export function nextUtcMidnight(now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1)
  )
}
export function startOfUtcDay(now = new Date()) {
  return new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  )
}

/** X (Twitter) intent link for a user generation. */
export function shareOnXUrl(opts: {
  symbol: string
  name: string
  kind: "image" | "video"
  url: string
}) {
  const text = `Made this ${opts.kind} of ${opts.name} ($${opts.symbol}) in Open Studio`
  const params = new URLSearchParams({ text, url: opts.url })
  return `https://x.com/intent/tweet?${params.toString()}`
}

/** X intent with a drop's caption prefilled (the poster attaches the media). */
export function postDropOnXUrl(caption: string) {
  return `https://x.com/intent/tweet?${new URLSearchParams({ text: caption }).toString()}`
}
