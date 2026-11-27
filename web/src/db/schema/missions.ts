// Owner: agent E (missions + creator dashboard + admin).
//
// Chain mirrors (written only by the indexer handler `worker/indexer/handlers/missions.ts`):
//   mission_vaults, missions, mission_entries.
// Off-chain state (server fns / jobs): mission_submissions (tweet URL + generation picked before the
// join tx), mission_disqualifications (creator moderation), mission_metric_snapshots (X metrics
// history), x_accounts / x_link_challenges / x_oauth_states (wallet <-> X account linking).
import {
  bigint,
  boolean,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uuid,
} from "drizzle-orm/pg-core"
import { address, txHash, uint256, ZERO } from "../columns"

/** On-chain status. "judging" is unused: "awaiting settlement" is derived (open + past deadline). */
export const missionStatus = pgEnum("mission_status", [
  "open",
  "judging",
  "settled",
  "cancelled",
])

/** One row per MissionVault, discovered from MissionVaultFactory.MissionVaultCreated. */
export const missionVaults = pgTable(
  "mission_vaults",
  {
    vault: address("vault").primaryKey(),
    token: address("token").notNull(),
    launcher: address("launcher").notNull(),
    creator: address("creator").notNull(),
    taxProcessor: address("tax_processor"),
    tokenName: text("token_name").notNull().default(""),
    tokenSymbol: text("token_symbol").notNull().default(""),
    // Aggregates below are recomputed from `vault_flows` on every vault event (replay-safe).
    /** Sum of RevenueSplit amounts (tax + direct transfers). */
    totalRevenue: uint256("total_revenue").notNull().default(ZERO),
    /** RevenueSplit shares, summed per bucket. */
    revenueMissions: uint256("revenue_missions").notNull().default(ZERO),
    revenueStudio: uint256("revenue_studio").notNull().default(ZERO),
    revenueCreator: uint256("revenue_creator").notNull().default(ZERO),
    revenueProtocol: uint256("revenue_protocol").notNull().default(ZERO),
    /** Sum of Funded (mission budget top-ups, incl. the 10% of the raise). */
    totalFunded: uint256("total_funded").notNull().default(ZERO),
    /** Sum of StudioFunded (incl. the 10% of the raise) and StudioDrawn. */
    studioFunded: uint256("studio_funded").notNull().default(ZERO),
    studioDrawn: uint256("studio_drawn").notNull().default(ZERO),
    /** Sum of CreatorClaimed / ProtocolClaimed. */
    creatorPaid: uint256("creator_paid").notNull().default(ZERO),
    protocolPaid: uint256("protocol_paid").notNull().default(ZERO),
    createdBlock: bigint("created_block", { mode: "bigint" }).notNull(),
    createdTx: txHash("created_tx").notNull(),
    lastDispatchAt: timestamp("last_dispatch_at", { withTimezone: true }),
    lastDispatchTx: txHash("last_dispatch_tx"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("mission_vaults_launcher_idx").on(t.launcher),
    index("mission_vaults_creator_idx").on(t.creator),
  ]
)

export const vaultFlowKind = pgEnum("vault_flow_kind", [
  "revenue",
  "fund",
  "studio_fund",
  "studio_draw",
  "creator_claim",
  "protocol_claim",
])

/**
 * One row per USD-moving Mission Vault event (RevenueSplit, Funded, StudioFunded, StudioDrawn,
 * CreatorClaimed, ProtocolClaimed). The source of the mission_vaults aggregates.
 */
export const vaultFlows = pgTable(
  "vault_flows",
  {
    txHash: txHash("tx_hash").notNull(),
    logIndex: integer("log_index").notNull(),
    vault: address("vault").notNull(),
    kind: vaultFlowKind("kind").notNull(),
    amount: uint256("amount").notNull(),
    /** RevenueSplit only (0 otherwise). */
    missionShare: uint256("mission_share").notNull().default(ZERO),
    studioShare: uint256("studio_share").notNull().default(ZERO),
    creatorShare: uint256("creator_share").notNull().default(ZERO),
    protocolShare: uint256("protocol_share").notNull().default(ZERO),
    /** Funder / creator / treasury, when the event names one. */
    counterparty: address("counterparty"),
    /** StudioDrawn batch ref (bytes32 hex). */
    ref: text("ref"),
    blockNumber: bigint("block_number", { mode: "bigint" }).notNull(),
    at: timestamp("at", { withTimezone: true }).notNull(),
  },
  (t) => [
    primaryKey({ columns: [t.txHash, t.logIndex] }),
    index("vault_flows_vault_idx").on(t.vault, t.blockNumber),
  ]
)

export type MissionKpi = "views" | "likes" | "reposts"

/** Missions mirrored from MissionCreated (+ metadata JSON at metadataURI). */
export const missions = pgTable(
  "missions",
  {
    vault: address("vault").notNull(),
    missionId: bigint("mission_id", { mode: "bigint" }).notNull(),
    launcher: address("launcher").notNull(),
    title: text("title").notNull().default(""),
    description: text("description").notNull().default(""),
    kpi: text("kpi").$type<MissionKpi>().notNull().default("views"),
    hashtags: jsonb("hashtags").$type<Array<string>>().notNull().default([]),
    metadataUri: text("metadata_uri").notNull(),
    rewardQuote: uint256("reward_quote").notNull().default(ZERO),
    rewardTokens: uint256("reward_tokens").notNull().default(ZERO),
    awardedQuote: uint256("awarded_quote").notNull().default(ZERO),
    awardedTokens: uint256("awarded_tokens").notNull().default(ZERO),
    /** Block time of MissionCreated (tweets must be posted after this). */
    openedAt: timestamp("opened_at", { withTimezone: true }).notNull(),
    deadline: timestamp("deadline", { withTimezone: true }).notNull(),
    status: missionStatus("status").notNull().default("open"),
    entrantCount: integer("entrant_count").notNull().default(0),
    winnerCount: integer("winner_count").notNull().default(0),
    createdTx: txHash("created_tx").notNull(),
    closedTx: txHash("closed_tx"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    /** Last metrics poll (job), and the one final snapshot taken after the deadline. */
    metricsPolledAt: timestamp("metrics_polled_at", { withTimezone: true }),
    finalSnapshotAt: timestamp("final_snapshot_at", { withTimezone: true }),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.vault, t.missionId] }),
    index("missions_launcher_idx").on(t.launcher),
    index("missions_status_idx").on(t.status, t.deadline),
  ]
)

export type MetricsSource = "x_api" | "dev_stub" | "manual"

/** Entrants (Joined) + latest metrics + reward state. */
export const missionEntries = pgTable(
  "mission_entries",
  {
    vault: address("vault").notNull(),
    missionId: bigint("mission_id", { mode: "bigint" }).notNull(),
    account: address("account").notNull(),
    xId: text("x_id").notNull(),
    xHandle: text("x_handle").notNull(),
    tweetId: text("tweet_id").notNull(),
    tweetUrl: text("tweet_url"),
    /** Optional generation the post uses (read-only reference to D's generations table). */
    generationId: uuid("generation_id"),
    joinedAt: timestamp("joined_at", { withTimezone: true }).notNull(),
    joinedTx: txHash("joined_tx").notNull(),
    views: bigint("views", { mode: "number" }),
    likes: bigint("likes", { mode: "number" }),
    reposts: bigint("reposts", { mode: "number" }),
    replies: bigint("replies", { mode: "number" }),
    metricsSource: text("metrics_source").$type<MetricsSource>(),
    metricsAt: timestamp("metrics_at", { withTimezone: true }),
    /** The tweet disappeared (deleted / protected); ranks last. */
    unavailable: boolean("unavailable").notNull().default(false),
    rewardQuote: uint256("reward_quote").notNull().default(ZERO),
    rewardTokens: uint256("reward_tokens").notNull().default(ZERO),
    claimed: boolean("claimed").notNull().default(false),
    claimedTx: txHash("claimed_tx"),
  },
  (t) => [
    primaryKey({ columns: [t.vault, t.missionId, t.account] }),
    index("mission_entries_account_idx").on(t.account),
    index("mission_entries_xid_idx").on(t.xId),
  ]
)

/** What the user submitted before sending join(): attached to the entry when Joined is indexed. */
export const missionSubmissions = pgTable(
  "mission_submissions",
  {
    vault: address("vault").notNull(),
    missionId: bigint("mission_id", { mode: "bigint" }).notNull(),
    account: address("account").notNull(),
    tweetId: text("tweet_id").notNull(),
    tweetUrl: text("tweet_url").notNull(),
    xId: text("x_id").notNull(),
    xHandle: text("x_handle").notNull(),
    generationId: uuid("generation_id"),
    tweetCreatedAt: timestamp("tweet_created_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.vault, t.missionId, t.account] })]
)

/** Creator moderation (off-chain, enforced at settlement). Admins can override. */
export const missionDisqualifications = pgTable(
  "mission_disqualifications",
  {
    vault: address("vault").notNull(),
    missionId: bigint("mission_id", { mode: "bigint" }).notNull(),
    account: address("account").notNull(),
    reason: text("reason").notNull(),
    by: address("by").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    overriddenBy: address("overridden_by"),
    overriddenAt: timestamp("overridden_at", { withTimezone: true }),
  },
  (t) => [primaryKey({ columns: [t.vault, t.missionId, t.account] })]
)

export const missionMetricSnapshots = pgTable(
  "mission_metric_snapshots",
  {
    id: serial("id").primaryKey(),
    vault: address("vault").notNull(),
    missionId: bigint("mission_id", { mode: "bigint" }).notNull(),
    account: address("account").notNull(),
    tweetId: text("tweet_id").notNull(),
    available: boolean("available").notNull(),
    views: bigint("views", { mode: "number" }),
    likes: bigint("likes", { mode: "number" }),
    reposts: bigint("reposts", { mode: "number" }),
    replies: bigint("replies", { mode: "number" }),
    source: text("source").$type<MetricsSource>().notNull(),
    isFinal: boolean("is_final").notNull().default(false),
    takenAt: timestamp("taken_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index("mission_metric_snapshots_mission_idx").on(
      t.vault,
      t.missionId,
      t.takenAt
    ),
  ]
)

export type XLinkMethod = "tweet" | "oauth"

/** Wallet <-> X account, unique both ways. */
export const xAccounts = pgTable(
  "x_accounts",
  {
    address: address("address").primaryKey(),
    xId: text("x_id").notNull(),
    /** Lowercase username. */
    xHandle: text("x_handle").notNull(),
    method: text("method").$type<XLinkMethod>().notNull(),
    /** Which X reader verified it ("x_api" | "dev_stub"), for transparency. */
    source: text("source").notNull(),
    verifyTweetId: text("verify_tweet_id"),
    linkedAt: timestamp("linked_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [unique("x_accounts_x_id_uq").on(t.xId)]
)

/** One-time code for "post a verification tweet". */
export const xLinkChallenges = pgTable("x_link_challenges", {
  address: address("address").primaryKey(),
  code: text("code").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

/** OAuth 2.0 PKCE state for "Sign in with X". */
export const xOauthStates = pgTable("x_oauth_states", {
  state: text("state").primaryKey(),
  address: address("address").notNull(),
  codeVerifier: text("code_verifier").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  returnTo: text("return_to"),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
})

/**
 * Missions' own catch-up cursor (see worker/jobs/missions.ts "missions.reconcile-index"): replays this
 * feature's indexer handler over blocks the shared indexer passed while running an older build.
 */
export const missionIndexState = pgTable("mission_index_state", {
  id: text("id").primaryKey(),
  lastBlock: bigint("last_block", { mode: "bigint" }).notNull(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
})

export type MissionVaultRow = typeof missionVaults.$inferSelect
export type VaultFlow = typeof vaultFlows.$inferSelect
export type Mission = typeof missions.$inferSelect
export type MissionEntry = typeof missionEntries.$inferSelect
export type XAccount = typeof xAccounts.$inferSelect
