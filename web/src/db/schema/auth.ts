// Owner: foundation. Feature agents may ADD nullable columns to `users` if needed; do not rename.
import { index, pgTable, text, timestamp } from "drizzle-orm/pg-core"
import { address } from "../columns"

export const users = pgTable("users", {
  address: address("address").primaryKey(),
  xHandle: text("x_handle"),
  displayName: text("display_name"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastSeenAt: timestamp("last_seen_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export const sessions = pgTable(
  "sessions",
  {
    /** HMAC-SHA256(SESSION_SECRET, cookie token), hex. The raw token only lives in the cookie. */
    id: text("id").primaryKey(),
    address: address("address")
      .notNull()
      .references(() => users.address, { onDelete: "cascade" }),
    chainId: text("chain_id").notNull(),
    userAgent: text("user_agent"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  },
  (t) => [index("sessions_address_idx").on(t.address)]
)

export const siweNonces = pgTable("siwe_nonces", {
  nonce: text("nonce").primaryKey(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  usedAt: timestamp("used_at", { withTimezone: true }),
})

export type User = typeof users.$inferSelect
