// Owner: agent C. Server-only helpers for characters: manifests, Flap IPFS metadata, chain sync
// and the read queries behind ./functions.ts. Also used by the indexer handler (launch.ts).
import "@tanstack/react-start/server-only"
import { and, asc, desc, eq, gte, ilike, or, sql } from "drizzle-orm"
import { getAddress, type Address } from "viem"
import { applyManifest, loadManifest } from "./manifest.server"
import { db, schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import { characterLauncherAbi, characterLauncherFactoryAbi } from "@/contracts"
import { deployment } from "@/lib/chain"
import { toWire } from "@/lib/amount"
import { getPublicClient } from "@/server/chain"
import { serverEnv } from "@/server/env"
import { getRequest } from "@tanstack/react-start/server"
import type {
  CharacterActivity,
  CharacterDetail,
  CharacterListItem,
  CharacterStatus,
  DirectoryStats,
} from "./types"

/** Public origin for absolute URLs (PUBLIC_BASE_URL, else the current request's origin). */
export function requestOrigin(): string {
  const base = serverEnv().PUBLIC_BASE_URL
  if (base) return base.replace(/\/$/, "")
  try {
    return new URL(getRequest().url).origin
  } catch {
    return "http://localhost:3210"
  }
}

const STATUS_BY_ENUM = ["funding", "launched", "failed"] as const

export async function isFactoryLauncher(launcher: Address): Promise<boolean> {
  if (!deployment) return false
  try {
    return await getPublicClient().readContract({
      address: deployment.characterLauncherFactory,
      abi: characterLauncherFactoryAbi,
      functionName: "isLauncher",
      args: [launcher],
    })
  } catch {
    return false
  }
}

/**
 * Upserts the character row from `launcher.info()` (source of truth), then fills the
 * off-chain parts from the manifest if they are missing. Returns false if the address is not
 * a launcher of our factory.
 */
export async function syncCharacterFromChain(
  launcherInput: string
): Promise<boolean> {
  const launcher = getAddress(launcherInput)
  if (!(await isFactoryLauncher(launcher))) return false
  const client = getPublicClient()
  const [info, salt] = await Promise.all([
    client.readContract({
      address: launcher,
      abi: characterLauncherAbi,
      functionName: "info",
    }),
    client.readContract({
      address: launcher,
      abi: characterLauncherAbi,
      functionName: "launchSalt",
    }),
  ])
  const zero = "0x0000000000000000000000000000000000000000"
  const launched = info.status === 1
  const values = {
    launcher: normAddress(launcher),
    creator: normAddress(info.creator),
    name: info.name,
    symbol: info.symbol,
    manifestUri: info.manifestURI,
    manifestHash: info.manifestHash,
    meta: info.meta || null,
    salt,
    target: info.targetRaise,
    raised: info.raised,
    backerCount: Number(info.backerCount),
    deadline: new Date(Number(info.deadline) * 1000),
    status: STATUS_BY_ENUM[info.status] ?? "funding",
    tokenAddress: info.token !== zero ? normAddress(info.token) : null,
    poolAddress: info.pool !== zero ? normAddress(info.pool) : null,
    vaultAddress: info.vault !== zero ? normAddress(info.vault) : null,
  } as const
  await db
    .insert(schema.characters)
    .values({ ...values, launchedAt: launched ? new Date() : null })
    .onConflictDoUpdate({
      target: schema.characters.launcher,
      set: {
        ...values,
        launchedAt: sql`coalesce(${schema.characters.launchedAt}, ${launched ? new Date() : null})`,
        updatedAt: new Date(),
      },
    })

  const [row] = await db
    .select({
      description: schema.characters.description,
      cover: schema.characters.coverUrl,
    })
    .from(schema.characters)
    .where(eq(schema.characters.launcher, values.launcher))
  if (row && (!row.description || !row.cover) && info.manifestURI) {
    const manifest = await loadManifest(info.manifestURI, info.manifestHash)
    if (manifest) await applyManifest(db, launcher, manifest)
  }
  return true
}

// ------------------------------------------------------------------ read queries

type CharacterRow = typeof schema.characters.$inferSelect

export function effectiveStatus(
  row: Pick<CharacterRow, "status" | "deadline">,
  now = Date.now()
): CharacterStatus {
  if (row.status === "launched") return "launched"
  if (row.status === "failed") return "failed"
  if (row.deadline && row.deadline.getTime() <= now) return "failed"
  return "funding"
}

function toListItem(row: CharacterRow): CharacterListItem {
  return {
    launcher: row.launcher,
    creator: row.creator,
    name: row.name,
    symbol: row.symbol,
    description: row.description,
    coverUrl: row.coverUrl,
    status: effectiveStatus(row),
    target: toWire(row.target),
    raised: toWire(row.raised),
    backerCount: row.backerCount,
    deadline: row.deadline?.toISOString() ?? null,
    launchedAt: row.launchedAt?.toISOString() ?? null,
    tokenAddress: row.tokenAddress,
    poolAddress: row.poolAddress,
    vaultAddress: row.vaultAddress,
    priceE18: row.priceE18 !== null ? toWire(row.priceE18) : null,
    volumeQuote: toWire(row.volumeQuote),
    tradeCount: row.tradeCount,
    createdAt: row.createdAt.toISOString(),
  }
}

export async function listCharacters(input: {
  q?: string
  filter?: "all" | "funding" | "live"
}): Promise<{ items: Array<CharacterListItem>; stats: DirectoryStats }> {
  const c = schema.characters
  const conds = []
  const q = input.q?.trim()
  if (q) {
    const like = `%${q.replace(/[%_\\]/g, (m) => `\\${m}`)}%`
    conds.push(
      or(
        ilike(c.name, like),
        ilike(c.symbol, like),
        ilike(c.description, like),
        ilike(c.creator, like),
        ilike(c.launcher, like)
      )
    )
  }
  if (input.filter === "live") conds.push(eq(c.status, "launched"))
  if (input.filter === "funding") {
    conds.push(eq(c.status, "funding"))
    conds.push(gte(c.deadline, new Date()))
  }
  const rows = await db
    .select()
    .from(c)
    .where(conds.length ? and(...conds) : undefined)
    .orderBy(
      sql`case when ${c.status} = 'launched' then 0 when ${c.status} = 'funding' and ${c.deadline} > now() then 1 else 2 end`,
      desc(c.volumeQuote),
      desc(c.createdAt)
    )
    .limit(200)

  const [agg] = await db
    .select({
      characters: sql<number>`count(*)::int`,
      live: sql<number>`count(*) filter (where ${c.status} = 'launched')::int`,
      funding: sql<number>`count(*) filter (where ${c.status} = 'funding' and ${c.deadline} > now())::int`,
      pledged: sql<string>`coalesce(sum(case when ${c.status} = 'launched' then ${c.target} else ${c.raised} end), 0)::text`,
      volume: sql<string>`coalesce(sum(${c.volumeQuote}), 0)::text`,
      backers: sql<number>`coalesce(sum(${c.backerCount}), 0)::int`,
    })
    .from(c)

  return {
    items: rows.map(toListItem),
    stats: {
      characters: agg?.characters ?? 0,
      live: agg?.live ?? 0,
      funding: agg?.funding ?? 0,
      pledged: (agg?.pledged ?? "0").split(".")[0],
      volume: (agg?.volume ?? "0").split(".")[0],
      backers: agg?.backers ?? 0,
    },
  }
}

export async function getCharacter(
  launcher: string
): Promise<CharacterDetail | null> {
  const key = normAddress(launcher)
  const [row] = await db
    .select()
    .from(schema.characters)
    .where(eq(schema.characters.launcher, key))
  if (!row) return null
  const variants = await db
    .select()
    .from(schema.characterVariants)
    .where(eq(schema.characterVariants.launcher, key))
    .orderBy(asc(schema.characterVariants.sortOrder))
  return {
    ...toListItem(row),
    manifestUri: row.manifestUri,
    manifestHash: row.manifestHash,
    rightsLicence: row.rightsLicence,
    meta: row.meta,
    salt: row.salt,
    reserveQuote: row.reserveQuote !== null ? toWire(row.reserveQuote) : null,
    reserveToken: row.reserveToken !== null ? toWire(row.reserveToken) : null,
    raiseSplit:
      row.raisePool !== null
        ? {
            pool: toWire(row.raisePool),
            studio: toWire(row.raiseStudio ?? 0n),
            missions: toWire(row.raiseMissions ?? 0n),
            creator: toWire(row.raiseCreator ?? 0n),
            protocol: toWire(row.raiseProtocol ?? 0n),
          }
        : null,
    variants: variants.map((v) => ({
      id: v.id,
      label: v.label,
      url: v.mediaUrl,
      isCover: v.isCover,
    })),
  }
}

export async function getCharacterActivity(
  launcher: string,
  interval: number
): Promise<CharacterActivity> {
  const key = normAddress(launcher)
  const k = schema.contributions
  const net = sql<string>`coalesce(sum(case when ${k.kind} = 'pledge' then ${k.amount} when ${k.kind} = 'refund' then -${k.amount} else 0 end), 0)::text`
  const [backers, trades, candles] = await Promise.all([
    db
      .select({
        account: k.contributor,
        pledged: sql<string>`coalesce(sum(${k.amount}) filter (where ${k.kind} = 'pledge'), 0)::text`,
        net,
        refunded: sql<boolean>`bool_or(${k.kind} = 'refund')`,
        claimed: sql<string>`coalesce(sum(${k.amount}) filter (where ${k.kind} = 'claim'), 0)::text`,
        pledges: sql<number>`(count(*) filter (where ${k.kind} = 'pledge'))::int`,
        firstAt: sql<string>`min(${k.createdAt})::text`,
        lastBlock: sql<string>`max(${k.blockNumber})::text`,
      })
      .from(k)
      .where(eq(k.launcher, key))
      .groupBy(k.contributor)
      .orderBy(
        sql`sum(${k.amount}) filter (where ${k.kind} = 'pledge') desc nulls last`
      )
      .limit(100),
    db
      .select()
      .from(schema.trades)
      .where(eq(schema.trades.launcher, key))
      .orderBy(desc(schema.trades.blockNumber), desc(schema.trades.logIndex))
      .limit(50),
    db
      .select()
      .from(schema.pricePoints)
      .where(
        and(
          eq(schema.pricePoints.launcher, key),
          eq(schema.pricePoints.interval, interval)
        )
      )
      .orderBy(desc(schema.pricePoints.bucketStart))
      .limit(300),
  ])
  return {
    backers: backers.map((b) => ({
      account: b.account,
      pledged: b.pledged.split(".")[0],
      net: b.net.split(".")[0],
      refunded: !!b.refunded,
      claimed: b.claimed.split(".")[0],
      pledges: b.pledges,
    })),
    trades: trades.map((t) => ({
      txHash: t.txHash,
      logIndex: t.logIndex,
      trader: t.trader,
      side: t.side,
      tokenAmount: toWire(t.tokenAmount),
      quoteAmount: toWire(t.quoteAmount),
      priceE18: toWire(t.priceE18),
      timestamp: t.timestamp.toISOString(),
    })),
    candles: candles.reverse().map((p) => ({
      t: p.bucketStart.toISOString(),
      open: toWire(p.openE18),
      high: toWire(p.highE18),
      low: toWire(p.lowE18),
      close: toWire(p.closeE18),
      volume: toWire(p.volumeQuote),
    })),
  }
}
