/**
 * Studio budget + access (server-only).
 *
 *   spendable  = MissionVault.studioBudget() (on-chain, read live) - undrawn spend (off-chain)
 *   undrawn    = sum(cost) of queued/running generations (reservations)
 *              + sum(cost) of succeeded generations whose draw is not confirmed yet
 *
 * Daily limits (UTC day): character cap = max(floor, startOfDayBudget / RUNWAY_DAYS) capped by
 * the budget, split DROP_SHARE / COMMUNITY_SHARE; each eligible user has a daily allowance
 * per character (creator: larger). Reservations take a per-character advisory lock so two
 * concurrent requests cannot both pass the checks.
 */
import "@tanstack/react-start/server-only"
import { and, eq, gte, inArray, isNull, ne, or, sql } from "drizzle-orm"
import { formatUnits, parseUnits, zeroAddress, type Address } from "viem"
import { characterLauncherAbi, erc20Abi, missionVaultAbi } from "@/contracts"
import { db, schema, type DbOrTx } from "@/db/client"
import { normAddress } from "@/db/columns"
import { getPublicClient } from "@/server/chain"
import { isAdmin } from "@/server/auth"
import {
  BUDGET_RUNWAY_DAYS,
  COMMUNITY_SHARE_BPS,
  CREATOR_DAILY_ALLOWANCE_USD,
  DAILY_SPEND_FLOOR_USD,
  DROP_SHARE_BPS,
  dropCadence,
  HOLDER_MIN_TOKENS,
  nextUtcMidnight,
  startOfUtcDay,
  usd,
  USER_DAILY_ALLOWANCE_USD,
} from "./config"

const { characters, generations, contributions } = schema

const HOLDER_MIN = parseUnits(String(HOLDER_MIN_TOKENS), 18)

// ------------------------------------------------------------------ on-chain

export interface CharacterChain {
  launcher: Address
  name: string
  symbol: string
  creator: Address
  status: "funding" | "launched" | "failed"
  vault: Address | null
  token: Address | null
}

/** Character row + vault/token (DB, falling back to the launcher contract). */
export async function getCharacterChain(
  launcher: Address
): Promise<CharacterChain | null> {
  const [c] = await db
    .select()
    .from(characters)
    .where(eq(characters.launcher, normAddress(launcher)))
  if (!c) return null
  let vault = c.vaultAddress
  let token = c.tokenAddress
  if (!vault || !token) {
    try {
      const pub = getPublicClient()
      const [v, t] = await Promise.all([
        pub.readContract({
          address: c.launcher,
          abi: characterLauncherAbi,
          functionName: "vault",
        }),
        pub.readContract({
          address: c.launcher,
          abi: characterLauncherAbi,
          functionName: "token",
        }),
      ])
      if (v !== zeroAddress) vault ??= normAddress(v)
      if (t !== zeroAddress) token ??= normAddress(t)
    } catch {
      // RPC down: treat as not launched (no budget).
    }
  }
  return {
    launcher: c.launcher,
    name: c.name,
    symbol: c.symbol,
    creator: c.creator,
    status: vault ? "launched" : c.status,
    vault: vault ?? null,
    token: token ?? null,
  }
}

export interface OnchainStudio {
  budget: bigint
  funded: bigint
  drawn: bigint
}

export async function readOnchainStudio(
  vault: Address
): Promise<OnchainStudio> {
  const pub = getPublicClient()
  const [budget, funded, drawn] = await Promise.all(
    (["studioBudget", "studioFunded", "studioDrawn"] as const).map((fn) =>
      pub.readContract({
        address: vault,
        abi: missionVaultAbi,
        functionName: fn,
      })
    )
  )
  return { budget, funded, drawn }
}

// ------------------------------------------------------------------ off-chain spend

const sumCost = sql<string>`coalesce(sum(${generations.cost}), 0)::text`
const big = (v: string | null | undefined) => BigInt((v ?? "0").split(".")[0])

/** Reserved + confirmed-but-undrawn spend for a character. */
export async function undrawnSpend(dbx: DbOrTx, launcher: Address) {
  const [r] = await dbx
    .select({ s: sumCost })
    .from(generations)
    .where(
      and(
        eq(generations.launcher, normAddress(launcher)),
        or(
          inArray(generations.status, ["queued", "running"]),
          and(eq(generations.status, "succeeded"), isNull(generations.drawnAt))
        )
      )
    )
  return big(r?.s)
}

export interface DaySpend {
  drops: bigint
  community: bigint
  dropsCount: number
  manualDrops: number
  mine: bigint
}

/** Today's (UTC) non-failed spend for a character, split by source, plus one user's. */
export async function daySpend(
  dbx: DbOrTx,
  launcher: Address,
  user?: Address | null
): Promise<DaySpend> {
  const since = startOfUtcDay()
  const rows = await dbx
    .select({
      source: generations.source,
      manual: generations.manual,
      mine: user
        ? sql<boolean>`${generations.userAddress} = ${normAddress(user)}`
        : sql<boolean>`false`,
      s: sumCost,
      n: sql<number>`count(*)::int`,
    })
    .from(generations)
    .where(
      and(
        eq(generations.launcher, normAddress(launcher)),
        ne(generations.status, "failed"),
        gte(generations.createdAt, since)
      )
    )
    .groupBy(sql`1, 2, 3`)
  const out: DaySpend = {
    drops: 0n,
    community: 0n,
    dropsCount: 0,
    manualDrops: 0,
    mine: 0n,
  }
  for (const r of rows) {
    const s = big(r.s)
    if (r.source === "drop") {
      out.drops += s
      out.dropsCount += r.n
      if (r.manual) out.manualDrops += r.n
    } else {
      out.community += s
      if (r.mine) out.mine += s
    }
  }
  return out
}

// ------------------------------------------------------------------ daily plan

export interface StudioDay {
  /** Spendable now (on-chain budget - undrawn), never negative. */
  available: bigint
  dailyCap: bigint
  dropCap: bigint
  communityCap: bigint
  dropsPerDay: number
  videosPerDay: number
  resetsAt: Date
}

export function planDay(available: bigint, spentToday: bigint): StudioDay {
  const startBudget = available + spentToday
  let cap = startBudget / BigInt(BUDGET_RUNWAY_DAYS)
  const floor = usd(DAILY_SPEND_FLOOR_USD)
  if (cap < floor) cap = floor
  if (cap > startBudget) cap = startBudget
  const cadence = dropCadence(Number(formatUnits(available, 18)))
  return {
    available,
    dailyCap: cap,
    dropCap: (cap * BigInt(DROP_SHARE_BPS)) / 10_000n,
    communityCap: (cap * BigInt(COMMUNITY_SHARE_BPS)) / 10_000n,
    dropsPerDay: cadence.dropsPerDay,
    videosPerDay: cadence.videosPerDay,
    resetsAt: nextUtcMidnight(),
  }
}

// ------------------------------------------------------------------ eligibility

export type StudioRole = "creator" | "backer" | "holder"

export interface Eligibility {
  role: StudioRole | null
  /** Token balance (base units) read on-chain, null if not read. */
  tokenBalance: bigint | null
  contributed: bigint
}

export async function getEligibility(
  c: CharacterChain,
  user: Address
): Promise<Eligibility> {
  const me = normAddress(user)
  if (normAddress(c.creator) === me)
    return { role: "creator", tokenBalance: null, contributed: 0n }
  const pub = getPublicClient()
  const [dbPledge, onchainPledge, balance] = await Promise.all([
    db
      .select({
        s: sql<string>`coalesce(sum(${contributions.amount}), 0)::text`,
      })
      .from(contributions)
      .where(
        and(
          eq(contributions.launcher, c.launcher),
          eq(contributions.contributor, me),
          eq(contributions.kind, "pledge")
        )
      )
      .then((r) => big(r[0]?.s))
      .catch(() => 0n),
    pub
      .readContract({
        address: c.launcher,
        abi: characterLauncherAbi,
        functionName: "contributionOf",
        args: [user],
      })
      .catch(() => 0n),
    c.token
      ? pub
          .readContract({
            address: c.token,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [user],
          })
          .catch(() => null)
      : Promise.resolve(null),
  ])
  const contributed = onchainPledge > dbPledge ? onchainPledge : dbPledge
  if (contributed > 0n)
    return { role: "backer", tokenBalance: balance, contributed }
  if (balance !== null && balance >= HOLDER_MIN)
    return { role: "holder", tokenBalance: balance, contributed }
  return { role: null, tokenBalance: balance, contributed }
}

export function allowanceFor(role: StudioRole | null): bigint {
  if (!role) return 0n
  return usd(
    role === "creator" ? CREATOR_DAILY_ALLOWANCE_USD : USER_DAILY_ALLOWANCE_USD
  )
}

// ------------------------------------------------------------------ status (read)

export interface StudioStatus {
  character: CharacterChain
  onchain: OnchainStudio | null
  undrawn: bigint
  day: StudioDay | null
  spent: DaySpend
  me: {
    address: Address
    isAdmin: boolean
    eligibility: Eligibility
    allowance: bigint
    remaining: bigint
  } | null
}

export async function getStudioStatus(
  launcher: Address,
  user: Address | null
): Promise<StudioStatus | null> {
  const c = await getCharacterChain(launcher)
  if (!c) return null
  const [onchain, undrawn, spent] = await Promise.all([
    c.vault ? readOnchainStudio(c.vault).catch(() => null) : null,
    undrawnSpend(db, c.launcher),
    daySpend(db, c.launcher, user),
  ])
  const available = onchain
    ? onchain.budget > undrawn
      ? onchain.budget - undrawn
      : 0n
    : 0n
  const day = onchain ? planDay(available, spent.drops + spent.community) : null
  let me: StudioStatus["me"] = null
  if (user) {
    const eligibility = c.vault
      ? await getEligibility(c, user)
      : { role: null, tokenBalance: null, contributed: 0n }
    const allowance = allowanceFor(eligibility.role)
    me = {
      address: normAddress(user),
      isAdmin: isAdmin(user),
      eligibility,
      allowance,
      remaining: allowance > spent.mine ? allowance - spent.mine : 0n,
    }
  }
  return { character: c, onchain, undrawn, day, spent, me }
}

// ------------------------------------------------------------------ reservation

export class BudgetError extends Error {
  constructor(
    message: string,
    public code:
      | "not_launched"
      | "not_eligible"
      | "allowance"
      | "community_cap"
      | "drop_cap"
      | "budget"
      | "unavailable"
  ) {
    super(message)
    this.name = "BudgetError"
  }
}

const fmt = (v: bigint) => {
  const n = Number(formatUnits(v, 18))
  return n >= 1 ? n.toFixed(2) : n.toFixed(n >= 0.01 ? 3 : 4)
}

/** Takes the per-character lock for the rest of the transaction. */
export async function lockCharacter(tx: DbOrTx, launcher: Address) {
  await tx.execute(
    sql`select pg_advisory_xact_lock(hashtext(${`studio:${normAddress(launcher)}`}))`
  )
}

/**
 * Checks budget + limits for a new spend of `cost` inside a transaction that already holds
 * the character lock. Throws BudgetError with a user-facing message.
 */
export async function assertCanSpend(
  tx: DbOrTx,
  opts: {
    c: CharacterChain
    onchainBudget: bigint
    cost: bigint
    source: "user" | "drop"
    user?: { address: Address; role: StudioRole | null }
    /** Drops started by hand skip the drop share check (still bounded by the budget). */
    ignoreDropCap?: boolean
  }
) {
  const { c, cost } = opts
  const [undrawn, spent] = await Promise.all([
    undrawnSpend(tx, c.launcher),
    daySpend(tx, c.launcher, opts.user?.address),
  ])
  const available =
    opts.onchainBudget > undrawn ? opts.onchainBudget - undrawn : 0n
  if (available < cost)
    throw new BudgetError(
      `${c.name}'s studio budget is too low for this ($${fmt(available)} left, this costs $${fmt(cost)}). It refills from trading tax, or anyone can top it up.`,
      "budget"
    )
  const day = planDay(available, spent.drops + spent.community)
  if (opts.source === "user") {
    const allowance = allowanceFor(opts.user?.role ?? null)
    if (spent.mine + cost > allowance)
      throw new BudgetError(
        `You have used $${fmt(spent.mine)} of today's $${fmt(allowance)} allowance for ${c.name}; this costs $${fmt(cost)}. It resets at 00:00 UTC.`,
        "allowance"
      )
    if (spent.community + cost > day.communityCap)
      throw new BudgetError(
        `Today's community budget for ${c.name} is used up ($${fmt(day.communityCap)} a day at the current budget). It resets at 00:00 UTC.`,
        "community_cap"
      )
  } else if (!opts.ignoreDropCap && spent.drops + cost > day.dropCap) {
    throw new BudgetError(
      `Today's drop budget for ${c.name} is used up ($${fmt(day.dropCap)}).`,
      "drop_cap"
    )
  }
  return { available, day, spent }
}
