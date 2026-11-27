// Owner: agent C. Launch factory / launcher (pledges, launch, refunds, claims) / DEX pair events.
// Contract: see ../types.ts. Writes characters, character_variants, contributions, trades,
// price_points.
import { and, eq, isNotNull, sql } from "drizzle-orm"
import type { Address } from "viem"
import { schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import {
  characterLauncherAbi,
  characterLauncherFactoryAbi,
  flapAddresses,
  flapTaxTokenAbi,
  uniswapV2PairAbi,
} from "@/contracts"
import { deployment } from "@/lib/chain"
import {
  applyManifest,
  CANDLE_INTERVALS,
  loadManifest,
} from "@/features/characters/manifest.server"
import {
  defineHandler,
  defineSource,
  isEvent,
  type HandlerContext,
} from "../types"

const k = schema.contributions
const t = schema.trades
const USD = normAddress(flapAddresses.usd)
const E18 = 10n ** 18n
const TRANSFER_TOPIC =
  "0xddf252ad1be2c89b69c2b068fc378daa952ba7f163c4a11628f55a4df523b3ef"

const processorCache = new Map<string, Address | null>()
async function taxProcessorOf(
  ctx: HandlerContext,
  token: Address
): Promise<Address | null> {
  if (processorCache.has(token)) return processorCache.get(token) ?? null
  try {
    const p = await ctx.publicClient.readContract({
      address: token,
      abi: flapTaxTokenAbi,
      functionName: "taxProcessor",
    })
    const v = /^0x0+$/.test(p) ? null : normAddress(p)
    processorCache.set(token, v)
    return v
  } catch {
    return null
  }
}

export const handler = defineHandler({
  name: "launch",
  sources: [
    defineSource({
      name: "factory",
      abi: characterLauncherFactoryAbi,
      events: ["CharacterLauncherCreated"],
      addresses: () =>
        deployment ? [deployment.characterLauncherFactory] : [],
    }),
    defineSource({
      name: "launcher",
      abi: characterLauncherAbi,
      events: [
        "Contributed",
        "Launched",
        "RaiseDistributed",
        "Refunded",
        "Claimed",
      ],
      addresses: async ({ db }) =>
        (
          await db
            .select({ a: schema.characters.launcher })
            .from(schema.characters)
        ).map((r) => r.a),
    }),
    defineSource({
      name: "pool",
      abi: uniswapV2PairAbi,
      events: ["Swap", "Sync"],
      addresses: async ({ db }) =>
        (
          await db
            .select({ a: schema.characters.poolAddress })
            .from(schema.characters)
            .where(isNotNull(schema.characters.poolAddress))
        ).map((r) => r.a as Address),
    }),
  ],

  async handle(log, ctx) {
    const c = schema.characters

    // ---------------------------------------------------------------- factory
    if (isEvent(log, characterLauncherFactoryAbi, "CharacterLauncherCreated")) {
      const a = log.args
      const launcher = normAddress(a.launcher)
      const createdAt = await ctx.getBlockTime(log.blockNumber)
      const values = {
        launcher,
        creator: normAddress(a.creator),
        name: a.name,
        symbol: a.symbol,
        manifestUri: a.manifestURI,
        manifestHash: a.manifestHash,
        salt: a.salt,
        target: a.targetRaise,
        deadline: new Date(Number(a.deadline) * 1000),
        createdBlock: log.blockNumber,
        createdTx: log.transactionHash,
      }
      await ctx.db
        .insert(c)
        .values({ ...values, createdAt })
        .onConflictDoUpdate({
          target: c.launcher,
          set: { ...values, createdAt, updatedAt: new Date() },
        })
      // Off-chain parts (description, variants) from the manifest, if the web did not
      // persist them already. A missing / mismatched manifest is not retried.
      const [row] = await ctx.db
        .select({ description: c.description, cover: c.coverUrl })
        .from(c)
        .where(eq(c.launcher, launcher))
      if (row && (!row.description || !row.cover)) {
        const manifest = await loadManifest(a.manifestURI, a.manifestHash)
        if (manifest) await applyManifest(ctx.db, a.launcher, manifest)
        else ctx.log(`launch: manifest unavailable for ${launcher}`)
      }
      return
    }

    // ---------------------------------------------------------------- launcher
    if (isEvent(log, characterLauncherAbi, "Contributed")) {
      const launcher = normAddress(log.address)
      await insertContribution(
        ctx,
        log,
        launcher,
        log.args.account,
        "pledge",
        log.args.amount
      )
      const [{ n }] = await ctx.db
        .select({
          n: sql<number>`count(distinct ${schema.contributions.contributor})::int`,
        })
        .from(schema.contributions)
        .where(
          and(
            eq(schema.contributions.launcher, launcher),
            eq(schema.contributions.kind, "pledge")
          )
        )
      await ctx.db
        .update(c)
        .set({
          raised: log.args.totalRaised,
          backerCount: n,
          updatedAt: new Date(),
        })
        .where(eq(c.launcher, launcher))
      return
    }

    if (isEvent(log, characterLauncherAbi, "Launched")) {
      const launcher = normAddress(log.address)
      const launchedAt = await ctx.getBlockTime(log.blockNumber)
      await ctx.db
        .update(c)
        .set({
          status: "launched",
          tokenAddress: normAddress(log.args.token),
          poolAddress: normAddress(log.args.pool),
          vaultAddress: normAddress(log.args.vault),
          raised: sql`${c.target}`,
          launchedAt,
          updatedAt: new Date(),
        })
        .where(eq(c.launcher, launcher))
      return
    }

    if (isEvent(log, characterLauncherAbi, "RaiseDistributed")) {
      // Emitted once, in the launch tx: absolute values, so a replay writes the same row.
      const a = log.args
      await ctx.db
        .update(c)
        .set({
          raisePool: a.poolQuote,
          raiseStudio: a.studioAmount,
          raiseMissions: a.missionAmount,
          raiseCreator: a.creatorAmount,
          raiseProtocol: a.protocolAmount,
          updatedAt: new Date(),
        })
        .where(eq(c.launcher, normAddress(log.address)))
      return
    }

    if (isEvent(log, characterLauncherAbi, "Refunded")) {
      const launcher = normAddress(log.address)
      await insertContribution(
        ctx,
        log,
        launcher,
        log.args.account,
        "refund",
        log.args.amount
      )
      await ctx.db
        .update(c)
        .set({
          status: "failed",
          // Recomputed from the contributions rows (replay-safe, never double-subtracts).
          raised: sql`greatest(coalesce((select sum(case when ${k.kind} = 'pledge' then ${k.amount} when ${k.kind} = 'refund' then -${k.amount} else 0 end) from ${k} where ${k.launcher} = ${launcher}), 0), 0)`,
          updatedAt: new Date(),
        })
        .where(eq(c.launcher, launcher))
      return
    }

    if (isEvent(log, characterLauncherAbi, "Claimed")) {
      const launcher = normAddress(log.address)
      await insertContribution(
        ctx,
        log,
        launcher,
        log.args.account,
        "claim",
        log.args.amount
      )
      return
    }

    // ---------------------------------------------------------------- pool
    if (
      isEvent(log, uniswapV2PairAbi, "Sync") ||
      isEvent(log, uniswapV2PairAbi, "Swap")
    ) {
      const pool = normAddress(log.address)
      const [ch] = await ctx.db
        .select({
          launcher: c.launcher,
          token: c.tokenAddress,
          price: c.priceE18,
        })
        .from(c)
        .where(eq(c.poolAddress, pool))
      if (!ch?.token) return
      // token0 is the lower address of the pair.
      const quoteIs0 = USD < normAddress(ch.token)
      const time = await ctx.getBlockTime(log.blockNumber)

      if (isEvent(log, uniswapV2PairAbi, "Sync")) {
        const rq = quoteIs0 ? log.args.reserve0 : log.args.reserve1
        const rt = quoteIs0 ? log.args.reserve1 : log.args.reserve0
        if (rt === 0n) return
        const price = (rq * E18) / rt
        await ctx.db
          .update(c)
          .set({
            priceE18: price,
            reserveQuote: rq,
            reserveToken: rt,
            updatedAt: new Date(),
          })
          .where(eq(c.launcher, ch.launcher))
        await upsertCandles(ctx, ch.launcher, time, price)
        return
      }

      // Swap: the pair emits Sync right before Swap, so `price` is already post-trade.
      const a = log.args
      const quoteIn = quoteIs0 ? a.amount0In : a.amount1In
      const quoteOut = quoteIs0 ? a.amount0Out : a.amount1Out
      const tokenIn = quoteIs0 ? a.amount1In : a.amount0In
      const tokenOut = quoteIs0 ? a.amount1Out : a.amount0Out
      const side = quoteIn > 0n ? "buy" : "sell"
      const quoteAmount = side === "buy" ? quoteIn : quoteOut
      const poolTokenAmount = side === "buy" ? tokenOut : tokenIn
      if (quoteAmount === 0n || poolTokenAmount === 0n) return
      const price = ch.price ?? (quoteAmount * E18) / poolTokenAmount
      const token = normAddress(ch.token)
      const recipient = normAddress(a.to)

      // The token's TaxProcessor liquidates collected tax by selling into the same pool
      // (inside a user's sell). That swap moves the price (Sync covers it) but is not a
      // user trade: keep it out of the trades list, volume and trade count.
      const processor = await taxProcessorOf(ctx, token)
      if (processor && recipient === processor) {
        await upsertCandles(ctx, ch.launcher, time, price)
        return
      }

      // Trader = tx sender; token amount = what the trader actually received (buy, net of
      // the buy tax) or spent (sell, including the sell tax), from the token's Transfer logs.
      let trader = recipient
      let tokenAmount = poolTokenAmount
      try {
        const receipt = await ctx.publicClient.getTransactionReceipt({
          hash: log.transactionHash,
        })
        trader = normAddress(receipt.from)
        let sum = 0n
        for (const l of receipt.logs) {
          if (normAddress(l.address) !== token || l.topics[0] !== TRANSFER_TOPIC) continue
          if (l.topics.length < 3) continue
          const from = normAddress(`0x${l.topics[1]!.slice(26)}`)
          const to = normAddress(`0x${l.topics[2]!.slice(26)}`)
          const value = BigInt(l.data)
          if (side === "buy" ? from === pool && to === recipient : from === trader)
            sum += value
        }
        if (sum > 0n) tokenAmount = sum
      } catch {
        // keep the pool-side amount and `to`; both are close enough for a label
      }

      await ctx.db
        .insert(schema.trades)
        .values({
          txHash: log.transactionHash,
          logIndex: log.logIndex,
          launcher: ch.launcher,
          trader,
          side,
          tokenAmount,
          quoteAmount,
          priceE18: price,
          blockNumber: log.blockNumber,
          timestamp: time,
        })
        .onConflictDoNothing()
      await ctx.db
        .update(c)
        .set({
          // Aggregates recomputed from the trades rows: replaying a log never double-counts.
          volumeQuote: sql`(select coalesce(sum(${t.quoteAmount}), 0) from ${t} where ${t.launcher} = ${ch.launcher})`,
          tradeCount: sql`(select count(*)::int from ${t} where ${t.launcher} = ${ch.launcher})`,
          lastTradeAt: time,
          updatedAt: new Date(),
        })
        .where(eq(c.launcher, ch.launcher))
      await upsertCandles(ctx, ch.launcher, time, price)
    }
  },
})

async function insertContribution(
  ctx: HandlerContext,
  log: {
    transactionHash: `0x${string}`
    logIndex: number
    blockNumber: bigint
  },
  launcher: Address,
  account: Address,
  kind: "pledge" | "refund" | "claim",
  amount: bigint
) {
  await ctx.db
    .insert(schema.contributions)
    .values({
      txHash: log.transactionHash,
      logIndex: log.logIndex,
      launcher,
      contributor: normAddress(account),
      kind,
      amount,
      blockNumber: log.blockNumber,
      createdAt: await ctx.getBlockTime(log.blockNumber),
    })
    .onConflictDoNothing()
}

async function upsertCandles(
  ctx: HandlerContext,
  launcher: Address,
  time: Date,
  price: bigint
) {
  const p = schema.pricePoints
  for (const interval of CANDLE_INTERVALS) {
    const ms = interval * 1000
    const bucketStart = new Date(Math.floor(time.getTime() / ms) * ms)
    const bucketEnd = new Date(bucketStart.getTime() + ms)
    // Bucket volume = sum of indexed trades in the bucket (replay-safe).
    const volume = sql`(select coalesce(sum(${t.quoteAmount}), 0) from ${t} where ${t.launcher} = ${launcher} and ${t.timestamp} >= ${bucketStart.toISOString()} and ${t.timestamp} < ${bucketEnd.toISOString()})`
    await ctx.db
      .insert(p)
      .values({
        launcher,
        interval,
        bucketStart,
        openE18: price,
        highE18: price,
        lowE18: price,
        closeE18: price,
        volumeQuote: volume,
      })
      .onConflictDoUpdate({
        target: [p.launcher, p.interval, p.bucketStart],
        set: {
          highE18: sql`greatest(${p.highE18}, ${price.toString()}::numeric)`,
          lowE18: sql`least(${p.lowE18}, ${price.toString()}::numeric)`,
          closeE18: price,
          volumeQuote: volume,
        },
      })
  }
}
