// Wire types for the studio server functions (client-safe). Amounts are USD base-unit
// decimal strings (18 decimals, see lib/amount.ts).
import type { AmountString } from "@/lib/amount"

export type GenerationStatus = "queued" | "running" | "succeeded" | "failed"
export type GenerationStage =
  "queued" | "directing" | "composing" | "animating" | "saving" | "done"

export interface StudioCharacter {
  launcher: string
  name: string
  symbol: string
  status: "funding" | "launched" | "failed"
  coverUrl: string | null
  creator: string
  variants: Array<{
    id: number
    label: string
    mediaUrl: string
    isCover: boolean
  }>
}

export interface GenerationDto {
  id: string
  shareCode: string
  /** "drop" = made by the automatic, LLM-directed drop pipeline (no human author). */
  source: "user" | "drop"
  /** Drops: suggested X caption. */
  caption: string | null
  kind: "image" | "video"
  status: GenerationStatus
  stage: GenerationStage
  prompt: string
  aspectRatio: string
  tier: string
  outputUrl: string | null
  outputContentType: string | null
  stillUrl: string | null
  /** Studio budget spend (reserved while running, final once succeeded). */
  cost: AmountString
  model: string | null
  provider: string
  error: string | null
  createdAt: string
  completedAt: string | null
  launcher: string
  character: { name: string; symbol: string; coverUrl: string | null }
  /** null for drops. */
  author: { address: string; xHandle: string | null } | null
  references: Array<{ variantId: number; label: string; mediaUrl: string }>
}

export interface OpenMissionRef {
  vault: string
  missionId: string
  title: string
  deadline: string
}

export interface GenerationPage {
  items: Array<GenerationDto>
  nextCursor: string | null
}

export interface DropFeed extends GenerationPage {
  /** Open missions per character (launcher, lowercase) for "Submit to a mission". */
  missions: Record<string, Array<OpenMissionRef>>
}

export type StudioRole = "creator" | "backer" | "holder"

/** Why a viewer can or cannot prompt the studio for a character right now. */
export type StudioBlock =
  | "signed_out"
  | "not_launched"
  | "not_eligible"
  | "allowance"
  | "community_cap"
  | "budget"
  | null

export interface StudioStatusDto {
  launcher: string
  name: string
  symbol: string
  launched: boolean
  vault: string | null
  token: string | null
  creator: string
  budget: {
    /** On-chain views (null before launch or if the RPC failed). */
    funded: AmountString | null
    drawn: AmountString | null
    onchain: AmountString | null
    /** Reserved + confirmed spend not yet drawn on-chain. */
    undrawn: AmountString
    /** Spendable now: onchain - undrawn. */
    available: AmountString
  }
  today: {
    dailyCap: AmountString
    dropCap: AmountString
    communityCap: AmountString
    dropSpent: AmountString
    communitySpent: AmountString
    dropsPerDay: number
    videosPerDay: number
    dropsToday: number
    resetsAt: string
  } | null
  me: {
    address: string
    isAdmin: boolean
    isCreator: boolean
    role: StudioRole | null
    tokenBalance: AmountString | null
    allowance: AmountString
    usedToday: AmountString
    remaining: AmountString
  } | null
  /** First reason the viewer cannot prompt (null = can, budget permitting per request). */
  block: StudioBlock
  blockMessage: string | null
  /** Creator/admin only. */
  direction: string | null
}

export interface StudioDrawDto {
  id: string
  amount: AmountString
  status: "pending" | "sent" | "confirmed" | "failed"
  txHash: string | null
  generationCount: number
  error: string | null
  createdAt: string
  confirmedAt: string | null
}
