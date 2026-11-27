// Owner: foundation (indexer core). Handlers write to their own feature tables, not here.
import {
  bigint,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import { txHash } from "../columns"

/** One row per indexer stream ("main"). lastBlock = highest fully-processed block. */
export const indexerCursors = pgTable("indexer_cursors", {
  id: text("id").primaryKey(),
  lastBlock: bigint("last_block", { mode: "bigint" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

/** Idempotency ledger: each handler sees a log at most once (unique on tx hash + log index + handler). */
export const processedLogs = pgTable(
  "processed_logs",
  {
    txHash: txHash("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    handler: text("handler").notNull(),
    eventName: text("event_name").notNull(),
    processedAt: timestamp("processed_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.txHash, t.logIndex, t.handler] }),
    index("processed_logs_block_idx").on(t.blockNumber),
  ]
)
