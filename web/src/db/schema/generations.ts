// Owner: agent S (generation studio + worker jobs). Funding: every generation is paid from
// the character's on-chain studio budget (MissionVault.studioBudget); `cost` is reserved when
// the row is created, released if it fails and drawn on-chain in batches (see ./studio.ts).
import {
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core"
import { address, uint256 } from "../columns"
import { characters } from "./characters"

export const generationKind = pgEnum("generation_kind", ["image", "video"])
export const generationStatus = pgEnum("generation_status", [
  "queued",
  "running",
  "succeeded",
  "failed",
])
/** Progress within a run (video is a two-stage pipeline). */
export const generationStage = pgEnum("generation_stage", [
  "queued",
  "directing", // drops: the LLM director is writing the scene + caption
  "composing", // character-consistent still (image model)
  "animating", // video job submitted, polling
  "saving",
  "done",
])

/** Who prompted it: a signed-in user, or the scheduled/LLM-directed drop pipeline. */
export const generationSource = pgEnum("generation_source", ["user", "drop"])

export interface GenerationReference {
  variantId: number
  label: string
  mediaUrl: string
}

export interface GenerationProviderCost {
  step: "director" | "image" | "still" | "video"
  model: string
  /** usage.cost in USD as reported by the provider (null if not reported). */
  costUsd: number | null
}

export const generations = pgTable(
  "generations",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    /** Short public slug (share links). */
    shareCode: text("share_code").notNull().unique(),
    /** Author (null for drops, which have a system author). */
    userAddress: address("user_address"),
    source: generationSource("source").notNull().default("user"),
    /** Drops: suggested X caption written by the director. */
    caption: text("caption"),
    /** Drops made by "Run a drop now" (creator/admin) rather than the schedule. */
    manual: boolean("manual").notNull().default(false),
    launcher: address("launcher")
      .notNull()
      .references(() => characters.launcher, { onDelete: "cascade" }),
    prompt: text("prompt").notNull(),
    kind: generationKind("kind").notNull(),
    status: generationStatus("status").notNull().default("queued"),
    stage: generationStage("stage").notNull().default("queued"),
    aspectRatio: text("aspect_ratio").notNull().default("1:1"),
    /** Quality tier key from the studio config ("fast" | "consistent"). */
    tier: text("tier").notNull().default("fast"),
    references: jsonb("references")
      .$type<Array<GenerationReference>>()
      .notNull()
      .default([]),
    /**
     * Studio budget spend, USD base units (18 decimals). While queued/running: the reserved
     * estimate. On success: the final spend (per-step provider cost, else the list price; never
     * above the reservation). Failed rows are released (not counted).
     */
    cost: uint256("cost").notNull(),
    /** Draw batch that settles this spend on-chain (studio_draws.id); null = not batched yet. */
    drawId: uuid("draw_id"),
    /** Set when that draw is confirmed on-chain. */
    drawnAt: timestamp("drawn_at", { withTimezone: true }),
    /** "openrouter" | "mock". */
    provider: text("provider").notNull(),
    /** Final model used (video: the animation model). */
    model: text("model"),
    /** Video: the first-frame still (stored copy). */
    stillUrl: text("still_url"),
    outputUrl: text("output_url"),
    outputContentType: text("output_content_type"),
    providerJobId: text("provider_job_id"),
    providerCosts: jsonb("provider_costs")
      .$type<Array<GenerationProviderCost>>()
      .notNull()
      .default([]),
    attempts: integer("attempts").notNull().default(0),
    /** Lease for the worker currently running this generation. */
    lockedUntil: timestamp("locked_until", { withTimezone: true }),
    error: text("error"),
    params: jsonb("params").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("generations_user_idx").on(t.userAddress, t.createdAt),
    index("generations_launcher_idx").on(t.launcher, t.createdAt),
    index("generations_status_idx").on(t.status, t.createdAt),
    index("generations_source_idx").on(t.source, t.launcher, t.createdAt),
    index("generations_draw_idx").on(t.drawId),
  ]
)

export type Generation = typeof generations.$inferSelect
