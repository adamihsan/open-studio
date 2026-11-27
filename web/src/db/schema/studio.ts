// Owner: agent S (studio budget).
//
// Money model: every launched character has an on-chain studio budget (MissionVault.studioBudget,
// 10% of the raise + 10% of vault tax revenue). Generations reserve their USD cost in
// `generations.cost` (off-chain) and the platform attester is reimbursed in batches with
// MissionVault.drawStudio(amount, ref). Spendable = studioBudget() - undrawn spend, where undrawn
// spend = active reservations + succeeded rows whose draw is not confirmed yet.
import {
  bigint,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
} from "drizzle-orm/pg-core"
import { address, txHash, uint256 } from "../columns"

/** Per-character studio settings edited by the creator. */
export const studioSettings = pgTable("studio_settings", {
  launcher: address("launcher").primaryKey(),
  /** Creator's standing direction for the drop director (free text). */
  direction: text("direction").notNull().default(""),
  updatedBy: address("updated_by"),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const studioDrawStatus = pgEnum("studio_draw_status", [
  "pending", // recorded, generations assigned, tx not signed yet (never reached the network)
  "sent", // signed (hash + raw tx stored BEFORE broadcast), waiting for the receipt
  "confirmed", // StudioDrawn observed / receipt success
  "failed", // never reached the chain (or reverted); generations released for re-batching
])

/**
 * One drawStudio call. Recorded (with its generations assigned) BEFORE the tx is sent; the
 * on-chain `ref` is deterministic for the batch (keccak256 of "osp.studio.draw:<id>") and the
 * StudioDrawn event indexes it, so a retry first looks for that event. The signed transaction
 * (fixed nonce) is stored before it is broadcast; a retry only rebroadcasts those exact bytes,
 * so one batch can never land twice.
 */
export const studioDraws = pgTable(
  "studio_draws",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    launcher: address("launcher").notNull(),
    vault: address("vault").notNull(),
    /** bytes32 hex passed as drawStudio(amount, ref). */
    ref: text("ref").notNull().unique(),
    amount: uint256("amount").notNull(),
    generationCount: integer("generation_count").notNull(),
    status: studioDrawStatus("status").notNull().default("pending"),
    txHash: txHash("tx_hash"),
    nonce: integer("nonce"),
    rawTx: text("raw_tx"),
    /** Block when the batch was recorded (lower bound for the StudioDrawn log lookup). */
    fromBlock: bigint("from_block", { mode: "bigint" }).notNull(),
    error: text("error"),
    /** "schedule" | "admin". */
    trigger: text("trigger").notNull().default("schedule"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
    confirmedAt: timestamp("confirmed_at", { withTimezone: true }),
  },
  (t) => [
    index("studio_draws_launcher_idx").on(t.launcher, t.createdAt),
    index("studio_draws_status_idx").on(t.status),
  ]
)

export type StudioDraw = typeof studioDraws.$inferSelect
