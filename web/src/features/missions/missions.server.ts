// Owner: agent E. Server-only queries and actions behind features/missions/functions.ts.
import "@tanstack/react-start/server-only"
import { and, asc, desc, eq, inArray, isNull, lt, or, sql, type SQL } from "drizzle-orm"
import { getAddress, isAddress, type Address } from "viem"
import { computeJoinCode, missionVaultAbi } from "@/contracts"
import { db, schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import { toWire } from "@/lib/amount"
import { requireDeployment } from "@/lib/chain"
import { httpError, type SessionUser } from "@/server/auth"
import { getPublicClient } from "@/server/chain"
import { missionPhase, parseTweetUrl, proposePayout, type MissionKpi } from "./lib"
import { snapshotMission } from "./metrics.server"
import { sendPlatformTx } from "./platform-tx.server"
import { getProofSigner } from "./proof-signer.server"
import { getXReader, XApiError, xReaderKind } from "./x-provider.server"
import { getLinkedX } from "./x-link.server"

const m = schema.missions
const v = schema.missionVaults
const c = schema.characters
const e = schema.missionEntries

export function addr(a: string): Address {
  if (!isAddress(a)) throw httpError(400, "Invalid address")
  return normAddress(a)
}

// ── wire shapes ─────────────────────────────────────────────────────────────────────────

export interface CharacterRef {
  launcher: string
  name: string
  symbol: string
  coverUrl: string | null
}

export interface MissionSummary {
  vault: string
  missionId: string
  title: string
  description: string
  kpi: MissionKpi
  hashtags: Array<string>
  rewardQuote: string
  rewardTokens: string
  awardedQuote: string
  awardedTokens: string
  openedAt: string
  deadline: string
  status: "open" | "judging" | "settled" | "cancelled"
  phase: ReturnType<typeof missionPhase>
  entrantCount: number
  winnerCount: number
  createdTx: string
  closedTx: string | null
  metricsPolledAt: string | null
  creator: string
  token: string
  character: CharacterRef
}

const summarySelect = {
  m,
  vCreator: v.creator,
  vToken: v.token,
  vName: v.tokenName,
  vSymbol: v.tokenSymbol,
  cName: c.name,
  cSymbol: c.symbol,
  cCover: c.coverUrl,
}

type SummaryRow = {
  m: typeof m.$inferSelect
  vCreator: string | null
  vToken: string | null
  vName: string | null
  vSymbol: string | null
  cName: string | null
  cSymbol: string | null
  cCover: string | null
}

function toSummary(r: SummaryRow): MissionSummary {
  const x = r.m
  return {
    vault: x.vault,
    missionId: x.missionId.toString(),
    title: x.title || `Mission #${x.missionId}`,
    description: x.description,
    kpi: x.kpi,
    hashtags: x.hashtags,
    rewardQuote: toWire(x.rewardQuote),
    rewardTokens: toWire(x.rewardTokens),
    awardedQuote: toWire(x.awardedQuote),
    awardedTokens: toWire(x.awardedTokens),
    openedAt: x.openedAt.toISOString(),
    deadline: x.deadline.toISOString(),
    status: x.status,
    phase: missionPhase(x.status, x.deadline),
    entrantCount: x.entrantCount,
    winnerCount: x.winnerCount,
    createdTx: x.createdTx,
    closedTx: x.closedTx,
    metricsPolledAt: x.metricsPolledAt?.toISOString() ?? null,
    creator: r.vCreator ?? "",
    token: r.vToken ?? "",
    character: {
      launcher: x.launcher,
      name: r.cName || r.vName || "Character",
      symbol: r.cSymbol || r.vSymbol || "",
      coverUrl: r.cCover,
    },
  }
}

function summaryQuery(where?: SQL) {
  return db
    .select(summarySelect)
    .from(m)
    .leftJoin(v, eq(v.vault, m.vault))
    .leftJoin(c, eq(c.launcher, m.launcher))
    .where(where)
}

export type MissionListFilter = "live" | "open" | "awaiting" | "settled" | "all"

export async function listMissions(filter: MissionListFilter, launcher?: string) {
  const now = new Date()
  const conds: Array<SQL | undefined> = [launcher ? eq(m.launcher, addr(launcher)) : undefined]
  if (filter === "open") conds.push(and(eq(m.status, "open"), sql`${m.deadline} > ${now}`))
  if (filter === "awaiting") conds.push(and(eq(m.status, "open"), lt(m.deadline, now)))
  if (filter === "settled") conds.push(eq(m.status, "settled"))
  if (filter === "live") conds.push(inArray(m.status, ["open", "settled"]))
  const rows = await summaryQuery(and(...conds))
    .orderBy(
      // open first (soonest deadline), then awaiting, then settled/cancelled (newest first)
      sql`case when ${m.status} = 'open' and ${m.deadline} > ${now} then 0 when ${m.status} = 'open' then 1 else 2 end`,
      sql`case when ${m.status} = 'open' then ${m.deadline} end asc`,
      desc(m.openedAt)
    )
    .limit(200)
  return rows.map(toSummary)
}

export async function missionCounts() {
  const now = new Date()
  const [r] = await db
    .select({
      open: sql<number>`count(*) filter (where ${m.status} = 'open' and ${m.deadline} > ${now})::int`,
      awaiting: sql<number>`count(*) filter (where ${m.status} = 'open' and ${m.deadline} <= ${now})::int`,
      settled: sql<number>`count(*) filter (where ${m.status} = 'settled')::int`,
      paidQuote: sql<string>`coalesce(sum(${m.awardedQuote}) filter (where ${m.status} = 'settled'), 0)::text`,
    })
    .from(m)
  return r
}

// ── leaderboard ─────────────────────────────────────────────────────────────────────────

export interface LeaderboardEntry {
  account: string
  xHandle: string
  xId: string
  tweetId: string
  tweetUrl: string
  joinedAt: string
  joinedTx: string
  views: number | null
  likes: number | null
  reposts: number | null
  replies: number | null
  metricsSource: string | null
  metricsAt: string | null
  unavailable: boolean
  score: number | null
  rank: number | null
  rewardQuote: string
  rewardTokens: string
  claimed: boolean
  generation: { id: string; url: string | null; kind: string; prompt: string } | null
  disqualification: {
    reason: string
    by: string
    at: string
    overriddenBy: string | null
    active: boolean
  } | null
}

export async function getLeaderboard(vault: Address, missionId: bigint, kpi: MissionKpi) {
  const rows = await db
    .select({
      e,
      dq: schema.missionDisqualifications,
      gId: schema.generations.id,
      gUrl: schema.generations.outputUrl,
      gKind: schema.generations.kind,
      gPrompt: schema.generations.prompt,
    })
    .from(e)
    .leftJoin(
      schema.missionDisqualifications,
      and(
        eq(schema.missionDisqualifications.vault, e.vault),
        eq(schema.missionDisqualifications.missionId, e.missionId),
        eq(schema.missionDisqualifications.account, e.account)
      )
    )
    .leftJoin(schema.generations, eq(schema.generations.id, e.generationId))
    .where(and(eq(e.vault, vault), eq(e.missionId, missionId)))
    .orderBy(asc(e.joinedAt))

  const list: Array<LeaderboardEntry> = rows.map((r) => {
    const dqActive = !!r.dq && !r.dq.overriddenBy
    const score = r.e[kpi]
    return {
      account: getAddress(r.e.account),
      xHandle: r.e.xHandle,
      xId: r.e.xId,
      tweetId: r.e.tweetId,
      tweetUrl: r.e.tweetUrl ?? `https://x.com/${r.e.xHandle}/status/${r.e.tweetId}`,
      joinedAt: r.e.joinedAt.toISOString(),
      joinedTx: r.e.joinedTx,
      views: r.e.views,
      likes: r.e.likes,
      reposts: r.e.reposts,
      replies: r.e.replies,
      metricsSource: r.e.metricsSource,
      metricsAt: r.e.metricsAt?.toISOString() ?? null,
      unavailable: r.e.unavailable,
      score,
      rank: null,
      rewardQuote: toWire(r.e.rewardQuote),
      rewardTokens: toWire(r.e.rewardTokens),
      claimed: r.e.claimed,
      generation: r.gId
        ? { id: r.gId, url: r.gUrl, kind: r.gKind ?? "image", prompt: r.gPrompt ?? "" }
        : null,
      disqualification: r.dq
        ? {
            reason: r.dq.reason,
            by: r.dq.by,
            at: r.dq.at.toISOString(),
            overriddenBy: r.dq.overriddenBy,
            active: dqActive,
          }
        : null,
    }
  })
  return rankEntries(list)
}

/** Eligible entries ranked by KPI (desc), unavailable tweets last, ties by join time. DQ'd: no rank. */
function rankEntries(list: Array<LeaderboardEntry>) {
  const eligible = list.filter((x) => !x.disqualification?.active)
  eligible.sort((a, b) => {
    if (a.unavailable !== b.unavailable) return a.unavailable ? 1 : -1
    const d = (b.score ?? -1) - (a.score ?? -1)
    if (d !== 0) return d
    return a.joinedAt.localeCompare(b.joinedAt)
  })
  eligible.forEach((x, i) => (x.rank = i + 1))
  const dq = list.filter((x) => x.disqualification?.active)
  return [...eligible, ...dq]
}

export async function getMissionDetail(vault: Address, missionId: bigint) {
  const [row] = await summaryQuery(and(eq(m.vault, vault), eq(m.missionId, missionId)))
  if (!row) return null
  const mission = toSummary(row)
  const entries = await getLeaderboard(vault, missionId, mission.kpi)
  return { mission, entries, xMode: xReaderKind(), proofMode: requireDeployment().xVerifierKind }
}

// ── vaults / creator ────────────────────────────────────────────────────────────────────

export async function getVaultRow(vault: Address) {
  const [row] = await db.select().from(v).where(eq(v.vault, vault))
  return row ?? null
}

export async function getVaultByLauncher(launcher: Address) {
  const [row] = await db.select().from(v).where(eq(v.launcher, launcher))
  if (!row) return null
  return {
    vault: row.vault,
    token: row.token,
    creator: row.creator,
    taxProcessor: row.taxProcessor,
    symbol: row.tokenSymbol,
    totalRevenue: toWire(row.totalRevenue),
    totalFunded: toWire(row.totalFunded),
    missions: await listMissions("all", launcher),
  }
}

export async function creatorDashboard(user: SessionUser) {
  const me = normAddress(user.address)
  const vaults = await db
    .select({
      v,
      cName: c.name,
      cSymbol: c.symbol,
      cCover: c.coverUrl,
      cStatus: c.status,
      cTarget: c.target,
      cRaiseCreator: c.raiseCreator,
    })
    .from(v)
    .leftJoin(c, eq(c.launcher, v.launcher))
    .where(eq(v.creator, me))
    .orderBy(desc(v.createdBlock))
  const funding = await db
    .select({ launcher: c.launcher, name: c.name, symbol: c.symbol, coverUrl: c.coverUrl, status: c.status })
    .from(c)
    .where(and(eq(c.creator, me), isNull(c.vaultAddress)))
  const launchedSet = new Set(vaults.map((r) => r.v.launcher))
  const missionRows = vaults.length
    ? await summaryQuery(inArray(m.vault, vaults.map((r) => r.v.vault))).orderBy(desc(m.openedAt))
    : []
  const missionsByVault = new Map<string, Array<MissionSummary>>()
  for (const r of missionRows) {
    const s = toSummary(r)
    missionsByVault.set(s.vault, [...(missionsByVault.get(s.vault) ?? []), s])
  }
  return {
    launched: vaults.map((r) => ({
      vault: r.v.vault,
      token: r.v.token,
      launcher: r.v.launcher,
      taxProcessor: r.v.taxProcessor,
      name: r.cName || r.v.tokenName || "Character",
      symbol: r.cSymbol || r.v.tokenSymbol,
      coverUrl: r.cCover,
      totalRevenue: toWire(r.v.totalRevenue),
      target: r.cTarget !== null ? toWire(r.cTarget) : null,
      /** Creator's share of the raise, paid in the launch tx (indexed RaiseDistributed). */
      raiseCreator: r.cRaiseCreator !== null ? toWire(r.cRaiseCreator) : null,
      /** Indexed tax revenue booked to the creator / paid out (live values come from chain reads). */
      revenueCreator: toWire(r.v.revenueCreator),
      creatorPaid: toWire(r.v.creatorPaid),
      missions: missionsByVault.get(r.v.vault) ?? [],
    })),
    funding: funding
      .filter((f) => !launchedSet.has(f.launcher))
      .map((f) => ({ ...f, status: f.status })),
  }
}

export async function assertVaultCreator(vault: Address, user: SessionUser) {
  const row = await getVaultRow(vault)
  let creator: Address | undefined = row?.creator
  if (!creator) {
    creator = await getPublicClient()
      .readContract({ address: vault, abi: missionVaultAbi, functionName: "creator" })
      .catch(() => undefined)
  }
  if (!creator) throw httpError(404, "Unknown vault")
  if (normAddress(creator) !== normAddress(user.address))
    throw httpError(403, "Only the character's creator can do this")
  return row
}

// ── join ────────────────────────────────────────────────────────────────────────────────

export async function prepareJoin(
  user: SessionUser,
  input: { vault: Address; missionId: bigint; tweetUrl: string; generationId?: string | null }
) {
  const { vault, missionId } = input
  const pub = getPublicClient()
  const linked = await getLinkedX(user.address)
  if (!linked) throw httpError(400, "Link your X account first")
  const parsed = parseTweetUrl(input.tweetUrl)
  if (!parsed) throw httpError(400, "Paste a post link like https://x.com/you/status/123…")

  const mission = await pub
    .readContract({ address: vault, abi: missionVaultAbi, functionName: "getMission", args: [missionId] })
    .catch(() => null)
  if (!mission) throw httpError(404, "Mission not found on-chain")
  if (mission.status !== 1) throw httpError(400, "This mission is closed")
  const deadlineMs = Number(mission.deadline) * 1000
  if (Date.now() > deadlineMs - 5_000) throw httpError(400, "The deadline has passed")

  const [joined, xJoined, used] = await Promise.all([
    pub.readContract({ address: vault, abi: missionVaultAbi, functionName: "hasJoined", args: [missionId, user.address] }),
    pub.readContract({ address: vault, abi: missionVaultAbi, functionName: "xAccountJoined", args: [missionId, BigInt(linked.xId)] }),
    pub.readContract({ address: vault, abi: missionVaultAbi, functionName: "tweetUsed", args: [BigInt(parsed.tweetId)] }),
  ])
  if (joined) throw httpError(409, "You already joined this mission")
  if (xJoined) throw httpError(409, `@${linked.xHandle} already joined this mission`)
  const [usedElsewhere] = await db
    .select({ vault: e.vault })
    .from(e)
    .where(eq(e.tweetId, parsed.tweetId))
    .limit(1)
  if (used || usedElsewhere) throw httpError(409, "That post was already used for a mission")

  const reader = getXReader()
  if (!reader) throw httpError(503, "X API is not configured on this server (X_BEARER_TOKEN)")
  let tweet
  try {
    tweet = (await reader.getTweets([{ id: parsed.tweetId, handle: parsed.handle }])).get(parsed.tweetId)
  } catch (err) {
    throw httpError(502, err instanceof XApiError ? err.message : "Could not read the post from X")
  }
  if (!tweet) throw httpError(404, "Post not found on X (deleted, protected, or wrong link)")
  if (tweet.authorId !== linked.xId)
    throw httpError(403, `That post is by @${tweet.authorHandle || parsed.handle}; your linked account is @${linked.xHandle}`)
  const openedMs = Number(mission.createdAt) * 1000
  if (tweet.createdAt.getTime() < openedMs - 60_000)
    throw httpError(400, "That post was published before the mission opened; post a new one")
  if (tweet.createdAt.getTime() > deadlineMs) throw httpError(400, "That post was published after the deadline")

  let generationId: string | null = null
  if (input.generationId) {
    const [g] = await db
      .select({
        id: schema.generations.id,
        launcher: schema.generations.launcher,
        user: schema.generations.userAddress,
        source: schema.generations.source,
      })
      .from(schema.generations)
      .where(eq(schema.generations.id, input.generationId))
    const [mv] = await db.select({ launcher: v.launcher }).from(v).where(eq(v.vault, vault))
    // Own generations, or a studio drop of the character (anyone may post a drop).
    if (!g || (g.source !== "drop" && (!g.user || normAddress(g.user) !== normAddress(user.address))))
      throw httpError(400, "That generation is not yours")
    if (mv && g.launcher !== mv.launcher) throw httpError(400, "That generation is of another character")
    generationId = g.id
  }

  const proof = {
    tweetId: BigInt(parsed.tweetId),
    xHandle: linked.xHandle.toLowerCase(),
    xId: BigInt(linked.xId),
    substring: computeJoinCode(vault, missionId, user.address),
  }
  const signature = await getProofSigner().sign(proof)

  await db
    .insert(schema.missionSubmissions)
    .values({
      vault,
      missionId,
      account: user.address,
      tweetId: parsed.tweetId,
      tweetUrl: `https://x.com/${tweet.authorHandle || parsed.handle}/status/${parsed.tweetId}`,
      xId: linked.xId,
      xHandle: linked.xHandle,
      generationId,
      tweetCreatedAt: tweet.createdAt,
    })
    .onConflictDoUpdate({
      target: [schema.missionSubmissions.vault, schema.missionSubmissions.missionId, schema.missionSubmissions.account],
      set: {
        tweetId: parsed.tweetId,
        tweetUrl: `https://x.com/${tweet.authorHandle || parsed.handle}/status/${parsed.tweetId}`,
        xId: linked.xId,
        xHandle: linked.xHandle,
        generationId,
        tweetCreatedAt: tweet.createdAt,
        createdAt: new Date(),
      },
    })

  return {
    proof: {
      tweetId: proof.tweetId.toString(),
      xHandle: proof.xHandle,
      xId: proof.xId.toString(),
      substring: proof.substring,
    },
    signature,
  }
}

export async function myGenerations(user: SessionUser, launcher: Address) {
  const g = schema.generations
  const rows = await db
    .select({ id: g.id, url: g.outputUrl, kind: g.kind, prompt: g.prompt, caption: g.caption, createdAt: g.createdAt, source: g.source })
    .from(g)
    // The user's own generations plus the character's studio drops (studio: agent S).
    .where(
      and(
        or(eq(g.userAddress, normAddress(user.address)), eq(g.source, "drop")),
        eq(g.launcher, launcher),
        eq(g.status, "succeeded")
      )
    )
    .orderBy(desc(g.createdAt))
    .limit(24)
  return rows.map((r) => ({ ...r, kind: r.kind, createdAt: r.createdAt.toISOString() }))
}

// ── moderation ──────────────────────────────────────────────────────────────────────────

async function requireOpenMission(vault: Address, missionId: bigint) {
  const [row] = await db.select().from(m).where(and(eq(m.vault, vault), eq(m.missionId, missionId)))
  if (!row) throw httpError(404, "Mission not found")
  if (row.status !== "open") throw httpError(400, "This mission is already closed")
  return row
}

const dqKey = (vault: Address, missionId: bigint, account: Address) =>
  and(
    eq(schema.missionDisqualifications.vault, vault),
    eq(schema.missionDisqualifications.missionId, missionId),
    eq(schema.missionDisqualifications.account, account)
  )

export async function disqualify(
  user: SessionUser,
  input: { vault: Address; missionId: bigint; account: Address; reason: string }
) {
  await assertVaultCreator(input.vault, user)
  await requireOpenMission(input.vault, input.missionId)
  const [entry] = await db
    .select({ a: e.account })
    .from(e)
    .where(and(eq(e.vault, input.vault), eq(e.missionId, input.missionId), eq(e.account, input.account)))
  if (!entry) throw httpError(404, "Entry not found")
  await db
    .insert(schema.missionDisqualifications)
    .values({ ...input, by: user.address })
    .onConflictDoUpdate({
      target: [
        schema.missionDisqualifications.vault,
        schema.missionDisqualifications.missionId,
        schema.missionDisqualifications.account,
      ],
      set: { reason: input.reason, by: user.address, at: new Date(), overriddenBy: null, overriddenAt: null },
    })
}

export async function undoDisqualify(
  user: SessionUser,
  input: { vault: Address; missionId: bigint; account: Address }
) {
  await assertVaultCreator(input.vault, user)
  await requireOpenMission(input.vault, input.missionId)
  await db.delete(schema.missionDisqualifications).where(dqKey(input.vault, input.missionId, input.account))
}

export async function adminOverrideDq(
  user: SessionUser,
  input: { vault: Address; missionId: bigint; account: Address; override: boolean }
) {
  await requireOpenMission(input.vault, input.missionId)
  await db
    .update(schema.missionDisqualifications)
    .set(
      input.override
        ? { overriddenBy: user.address, overriddenAt: new Date() }
        : { overriddenBy: null, overriddenAt: null }
    )
    .where(dqKey(input.vault, input.missionId, input.account))
}

// ── admin ───────────────────────────────────────────────────────────────────────────────

export async function adminQueue() {
  const now = new Date()
  const rows = await summaryQuery(and(eq(m.status, "open"), lt(m.deadline, now))).orderBy(asc(m.deadline))
  const out = []
  for (const r of rows) {
    const mission = toSummary(r)
    const entries = await getLeaderboard(r.m.vault, r.m.missionId, mission.kpi)
    const eligible = entries.filter((x) => x.rank !== null)
    const proposal = proposePayout(eligible.length, r.m.rewardQuote, r.m.rewardTokens).map((p, i) => ({
      account: eligible[i].account,
      quote: toWire(p.quote),
      tokens: toWire(p.tokens),
    }))
    out.push({ mission, entries, proposal })
  }
  const open = await summaryQuery(and(eq(m.status, "open"), sql`${m.deadline} > ${now}`)).orderBy(asc(m.deadline))
  return { awaiting: out, open: open.map(toSummary), xMode: xReaderKind() }
}

/** Every Mission Vault with its indexed protocol totals (live claimable is read on the client). */
export async function adminVaults() {
  const rows = await db
    .select({ v, cName: c.name, cSymbol: c.symbol, cCover: c.coverUrl, cProtocol: c.raiseProtocol })
    .from(v)
    .leftJoin(c, eq(c.launcher, v.launcher))
    .orderBy(desc(v.createdBlock))
  return rows.map((r) => ({
    vault: r.v.vault,
    launcher: r.v.launcher,
    name: r.cName || r.v.tokenName || "Character",
    symbol: r.cSymbol || r.v.tokenSymbol,
    coverUrl: r.cCover,
    /** Protocol share of the raise, paid to the treasury at launch. */
    raiseProtocol: r.cProtocol !== null ? toWire(r.cProtocol) : null,
    revenueProtocol: toWire(r.v.revenueProtocol),
    protocolPaid: toWire(r.v.protocolPaid),
  }))
}

export async function setManualMetrics(input: {
  vault: Address
  missionId: bigint
  account: Address
  views: number | null
  likes: number | null
  reposts: number | null
  replies: number | null
}) {
  const { vault, missionId, account, ...metrics } = input
  const now = new Date()
  const [row] = await db
    .update(e)
    .set({ ...metrics, metricsSource: "manual", metricsAt: now, unavailable: false })
    .where(and(eq(e.vault, vault), eq(e.missionId, missionId), eq(e.account, account)))
    .returning({ tweetId: e.tweetId })
  if (!row) throw httpError(404, "Entry not found")
  await db.insert(schema.missionMetricSnapshots).values({
    vault,
    missionId,
    account,
    tweetId: row.tweetId,
    available: true,
    ...metrics,
    source: "manual",
    takenAt: now,
  })
}

export async function adminSnapshot(vault: Address, missionId: bigint) {
  if (!getXReader()) throw httpError(503, "X API is not configured (X_BEARER_TOKEN); enter metrics manually")
  const [row] = await db.select().from(m).where(and(eq(m.vault, vault), eq(m.missionId, missionId)))
  if (!row) throw httpError(404, "Mission not found")
  try {
    return await snapshotMission(db, vault, missionId, { final: row.deadline.getTime() <= Date.now() })
  } catch (err) {
    throw httpError(502, err instanceof Error ? err.message : "Snapshot failed")
  }
}

export async function settleMission(input: {
  vault: Address
  missionId: bigint
  winners: Array<{ account: Address; quote: bigint; tokens: bigint }>
}) {
  const { vault, missionId } = input
  const [row] = await db.select().from(m).where(and(eq(m.vault, vault), eq(m.missionId, missionId)))
  if (!row) throw httpError(404, "Mission not found")
  const pub = getPublicClient()
  const chain = await pub.readContract({ address: vault, abi: missionVaultAbi, functionName: "getMission", args: [missionId] })
  if (chain.status !== 1) throw httpError(400, "Mission is not open on-chain")
  const head = await pub.getBlock()
  if (head.timestamp < chain.deadline) throw httpError(400, "The deadline has not passed on-chain yet")

  const winners = input.winners.filter((w) => w.quote > 0n || w.tokens > 0n)
  if (winners.length > 500) throw httpError(400, "At most 500 winners")
  const seen = new Set<string>()
  for (const w of winners) {
    const k = normAddress(w.account)
    if (seen.has(k)) throw httpError(400, `Duplicate winner ${w.account}`)
    seen.add(k)
  }
  const sumQ = winners.reduce((a, w) => a + w.quote, 0n)
  const sumT = winners.reduce((a, w) => a + w.tokens, 0n)
  if (sumQ > chain.rewardQuote || sumT > chain.rewardToken) throw httpError(400, "Payouts exceed the mission rewards")

  if (winners.length) {
    const entries = await getLeaderboard(vault, missionId, row.kpi)
    const byAccount = new Map(entries.map((x) => [normAddress(x.account), x]))
    for (const w of winners) {
      const x = byAccount.get(normAddress(w.account))
      if (!x) throw httpError(400, `${w.account} is not an entrant`)
      if (x.disqualification?.active)
        throw httpError(400, `@${x.xHandle} is disqualified; override the disqualification first`)
    }
  }

  try {
    const { hash, receipt } = await sendPlatformTx({
      address: vault,
      abi: missionVaultAbi,
      functionName: "settle",
      args: [
        missionId,
        winners.map((w) => getAddress(w.account)),
        winners.map((w) => w.quote),
        winners.map((w) => w.tokens),
      ],
    })
    const after = await pub.readContract({ address: vault, abi: missionVaultAbi, functionName: "getMission", args: [missionId] })
    return {
      hash,
      blockNumber: receipt.blockNumber.toString(),
      status: after.status === 2 ? "settled" : String(after.status),
      awardedQuote: toWire(after.awardedQuote),
      awardedTokens: toWire(after.awardedToken),
      winnerCount: after.winnerCount,
    }
  } catch (err) {
    const msg = err instanceof Error ? ((err as { shortMessage?: string }).shortMessage ?? err.message) : String(err)
    throw httpError(502, `Settle failed: ${msg.slice(0, 300)}`)
  }
}

export function joinCodeFor(vault: Address, missionId: bigint, account: Address) {
  return computeJoinCode(vault, missionId, account)
}

