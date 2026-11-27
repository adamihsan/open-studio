// Owner: agent C (launch wizard / character page / trading / launch indexer handler).
// First draft: refine freely in THIS file. Other features reference `characters.launcher`.
import {
  bigint,
  boolean,
  index,
  integer,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
} from "drizzle-orm/pg-core"
import { address, txHash, uint256, ZERO } from "../columns"

export const characterStatus = pgEnum("character_status", [
  "funding",
  "launched",
  "failed",
])

export const characters = pgTable(
  "characters",
  {
    /** The per-character launcher contract: the character's on-chain identity and URL key (/c/$launcher). */
    launcher: address("launcher").primaryKey(),
    creator: address("creator").notNull(),
    name: text("name").notNull(),
    symbol: text("symbol").notNull(),
    description: text("description").notNull().default(""),
    manifestUri: text("manifest_uri"),
    manifestHash: text("manifest_hash"),
    /** Licence id from the manifest's rights declaration (null = none declared). */
    rightsLicence: text("rights_licence"),
    coverUrl: text("cover_url"),
    tokenAddress: address("token_address"),
    poolAddress: address("pool_address"),
    vaultAddress: address("vault_address"),
    status: characterStatus("status").notNull().default("funding"),
    /** Funding target / raised so far, stablecoin base units (18 decimals). */
    target: uint256("target").notNull(),
    raised: uint256("raised").notNull().default(ZERO),
    deadline: timestamp("deadline", { withTimezone: true }),
    launchedAt: timestamp("launched_at", { withTimezone: true }),
    /** Flap token metadata CID (the `meta` launch param; IPFS via flap.mypinata.cloud). */
    meta: text("meta"),
    /** Raw launch salt (bytes32 hex); the token address is CREATE2(Portal, salt) and ends in 7777. */
    salt: text("salt"),
    /**
     * Raise split executed in the launch tx (launcher `RaiseDistributed`), quote base units.
     * Null until the character launched. pool + studio + missions + creator + protocol = target.
     */
    raisePool: uint256("raise_pool"),
    raiseStudio: uint256("raise_studio"),
    raiseMissions: uint256("raise_missions"),
    raiseCreator: uint256("raise_creator"),
    raiseProtocol: uint256("raise_protocol"),
    /** Distinct backers (wallets that pledged). */
    backerCount: integer("backer_count").notNull().default(0),
    /** Last pool price, quote per 1 token scaled 1e18 (from the pool's Sync). */
    priceE18: uint256("price_e18"),
    /** Last pool reserves (from Sync), base units. */
    reserveQuote: uint256("reserve_quote"),
    reserveToken: uint256("reserve_token"),
    /** All-time swap volume in quote base units, and swap count. */
    volumeQuote: uint256("volume_quote").notNull().default(ZERO),
    tradeCount: integer("trade_count").notNull().default(0),
    lastTradeAt: timestamp("last_trade_at", { withTimezone: true }),
    createdBlock: bigint("created_block", { mode: "bigint" }),
    createdTx: txHash("created_tx"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("characters_creator_idx").on(t.creator),
    index("characters_status_idx").on(t.status),
    index("characters_token_idx").on(t.tokenAddress),
  ]
)

export const characterVariants = pgTable(
  "character_variants",
  {
    id: serial("id").primaryKey(),
    launcher: address("launcher")
      .notNull()
      .references(() => characters.launcher, { onDelete: "cascade" }),
    label: text("label").notNull(),
    mediaUrl: text("media_url").notNull(),
    sortOrder: integer("sort_order").notNull().default(0),
    isCover: boolean("is_cover").notNull().default(false),
  },
  (t) => [index("character_variants_launcher_idx").on(t.launcher)]
)

export const contributionKind = pgEnum("contribution_kind", [
  "pledge",
  "refund",
  "claim",
])

/** Pledges (and refunds/claims) mirrored from launcher events. */
export const contributions = pgTable(
  "contributions",
  {
    txHash: txHash("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    launcher: address("launcher").notNull(),
    contributor: address("contributor").notNull(),
    kind: contributionKind("kind").notNull().default("pledge"),
    amount: uint256("amount").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.txHash, t.logIndex] }),
    index("contributions_launcher_idx").on(t.launcher),
    index("contributions_contributor_idx").on(t.contributor),
  ]
)

export const tradeSide = pgEnum("trade_side", ["buy", "sell"])

/** Swaps on the character token's DEX pool. */
export const trades = pgTable(
  "trades",
  {
    txHash: txHash("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    launcher: address("launcher").notNull(),
    trader: address("trader").notNull(),
    side: tradeSide("side").notNull(),
    tokenAmount: uint256("token_amount").notNull(),
    quoteAmount: uint256("quote_amount").notNull(),
    /** Quote per 1 token, scaled 1e18. */
    priceE18: uint256("price_e18").notNull(),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    timestamp: timestamp("timestamp", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.txHash, t.logIndex] }),
    index("trades_launcher_time_idx").on(t.launcher, t.timestamp),
  ]
)

/** OHLCV candles derived from trades. */
export const pricePoints = pgTable(
  "price_points",
  {
    launcher: address("launcher").notNull(),
    /** Candle size in seconds (e.g. 300, 3600). */
    interval: integer("interval").notNull(),
    bucketStart: timestamp("bucket_start", { withTimezone: true }).notNull(),
    openE18: uint256("open_e18").notNull(),
    highE18: uint256("high_e18").notNull(),
    lowE18: uint256("low_e18").notNull(),
    closeE18: uint256("close_e18").notNull(),
    volumeQuote: uint256("volume_quote").notNull().default(ZERO),
  },
  (t) => [primaryKey({ columns: [t.launcher, t.interval, t.bucketStart] })]
)

export type Character = typeof characters.$inferSelect
export type CharacterVariant = typeof characterVariants.$inferSelect
