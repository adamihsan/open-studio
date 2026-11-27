// Owner: agent E. Mission Vaults: discovered from MissionVaultFactory.MissionVaultCreated (independent of
// the characters table), then every vault's mission / entry / reward / revenue events.
import { and, eq, sql, type SQL } from "drizzle-orm"
import type { Address } from "viem"
import { erc20Abi, flapTaxTokenAbi, missionVaultAbi, missionVaultFactoryAbi } from "@/contracts"
import { schema, type Db, type DbTx } from "@/db/client"
import { normAddress } from "@/db/columns"
import { deployment } from "@/lib/chain"
import { readMissionMetadata } from "@/features/missions/metadata.server"
import { SNAPSHOT_ENTRY_JOB } from "@/features/missions/metrics.server"
import { defineHandler, defineSource, isEvent } from "../types"

export const handler = defineHandler({
  name: "missions",
  sources: [
    defineSource({
      name: "vault-factory",
      abi: missionVaultFactoryAbi,
      events: ["MissionVaultCreated"],
      addresses: () => (deployment ? [deployment.missionVaultFactory] : []),
    }),
    defineSource({
      name: "vault",
      abi: missionVaultAbi,
      events: [
        "MissionCreated",
        "Joined",
        "WinnerAwarded",
        "MissionSettled",
        "MissionCancelled",
        "RewardClaimed",
        "RevenueSplit",
        "Funded",
        "StudioFunded",
        "StudioDrawn",
        "CreatorClaimed",
        "ProtocolClaimed",
      ],
      addresses: async ({ db }) =>
        (await db.select({ v: schema.missionVaults.vault }).from(schema.missionVaults)).map((r) => r.v),
    }),
  ],

  async handle(log, ctx) {
    const { db } = ctx
    const vault = normAddress(log.address)
    const txHash = log.transactionHash

    if (isEvent(log, missionVaultFactoryAbi, "MissionVaultCreated")) {
      const token = log.args.token
      const read = <T>(p: Promise<T>, fallback: T) => p.catch(() => fallback)
      const [taxProcessor, name, symbol] = await Promise.all([
        read(
          ctx.publicClient.readContract({ address: token, abi: flapTaxTokenAbi, functionName: "taxProcessor" }),
          null as Address | null
        ),
        read(ctx.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "name" }), ""),
        read(ctx.publicClient.readContract({ address: token, abi: erc20Abi, functionName: "symbol" }), ""),
      ])
      await db
        .insert(schema.missionVaults)
        .values({
          vault: log.args.vault,
          token,
          launcher: log.args.launcher,
          creator: log.args.creator,
          taxProcessor:
            taxProcessor && taxProcessor !== "0x0000000000000000000000000000000000000000" ? taxProcessor : null,
          tokenName: name,
          tokenSymbol: symbol,
          createdBlock: log.blockNumber,
          createdTx: txHash,
        })
        .onConflictDoNothing()
      await recomputeVaultTotals(db, normAddress(log.args.vault))
      return
    }

    const missionKey = (missionId: bigint) =>
      and(eq(schema.missions.vault, vault), eq(schema.missions.missionId, missionId))
    const entryKey = (missionId: bigint, account: string) =>
      and(
        eq(schema.missionEntries.vault, vault),
        eq(schema.missionEntries.missionId, missionId),
        eq(schema.missionEntries.account, normAddress(account))
      )

    // Count instead of increment: robust if a catch-up pass replays events out of range order.
    const recountEntrants = (missionId: bigint) =>
      db
        .update(schema.missions)
        .set({
          entrantCount: sql`(select count(*)::int from ${schema.missionEntries} where ${schema.missionEntries.vault} = ${vault} and ${schema.missionEntries.missionId} = ${missionId})`,
          updatedAt: new Date(),
        })
        .where(missionKey(missionId))

    if (isEvent(log, missionVaultAbi, "MissionCreated")) {
      const [v] = await db
        .select({ launcher: schema.missionVaults.launcher })
        .from(schema.missionVaults)
        .where(eq(schema.missionVaults.vault, vault))
      const meta = await readMissionMetadata(log.args.metadataURI)
      await db
        .insert(schema.missions)
        .values({
          vault,
          missionId: log.args.missionId,
          launcher: v?.launcher ?? vault,
          title: meta?.title ?? "",
          description: meta?.description ?? "",
          kpi: meta?.kpi ?? "views",
          hashtags: meta?.hashtags ?? [],
          metadataUri: log.args.metadataURI,
          rewardQuote: log.args.rewardQuote,
          rewardTokens: log.args.rewardToken,
          openedAt: await ctx.getBlockTime(log.blockNumber),
          deadline: new Date(Number(log.args.deadline) * 1000),
          createdTx: txHash,
        })
        .onConflictDoNothing()
      await recountEntrants(log.args.missionId)
      return
    }

    if (isEvent(log, missionVaultAbi, "Joined")) {
      const { missionId, account } = log.args
      const [sub] = await db
        .select()
        .from(schema.missionSubmissions)
        .where(
          and(
            eq(schema.missionSubmissions.vault, vault),
            eq(schema.missionSubmissions.missionId, missionId),
            eq(schema.missionSubmissions.account, normAddress(account))
          )
        )
      const tweetId = log.args.tweetId.toString()
      const matches = sub && sub.tweetId === tweetId
      await db
        .insert(schema.missionEntries)
        .values({
          vault,
          missionId,
          account,
          xId: log.args.xId.toString(),
          xHandle: log.args.xHandle.toLowerCase(),
          tweetId,
          tweetUrl: matches ? sub.tweetUrl : `https://x.com/${log.args.xHandle}/status/${tweetId}`,
          generationId: matches ? sub.generationId : null,
          joinedAt: await ctx.getBlockTime(log.blockNumber),
          joinedTx: txHash,
        })
        .onConflictDoNothing()
      await recountEntrants(missionId)
      // First metrics snapshot right away (the scheduled poll takes over after that). At-least-once;
      // the job is idempotent and the poll also picks up entries that still have no metrics.
      // Best effort: a worker without jobs (--no-jobs, a rebuild) has no queue; the poll covers it.
      await ctx
        .send(
          SNAPSHOT_ENTRY_JOB,
          { vault, missionId: missionId.toString(), account: normAddress(account) },
          { singletonKey: `${vault}:${missionId}:${normAddress(account)}` }
        )
        .catch((err: unknown) =>
          ctx.log(`missions: first-snapshot job not enqueued (${err instanceof Error ? err.message : String(err)})`)
        )
      return
    }

    if (isEvent(log, missionVaultAbi, "WinnerAwarded")) {
      await db
        .update(schema.missionEntries)
        .set({ rewardQuote: log.args.quoteAmount, rewardTokens: log.args.tokenAmount })
        .where(entryKey(log.args.missionId, log.args.account))
      return
    }

    if (isEvent(log, missionVaultAbi, "MissionSettled")) {
      await db
        .update(schema.missions)
        .set({
          status: "settled",
          awardedQuote: log.args.awardedQuote,
          awardedTokens: log.args.awardedToken,
          winnerCount: Number(log.args.winnerCount),
          closedTx: txHash,
          closedAt: await ctx.getBlockTime(log.blockNumber),
          updatedAt: new Date(),
        })
        .where(missionKey(log.args.missionId))
      return
    }

    if (isEvent(log, missionVaultAbi, "MissionCancelled")) {
      await db
        .update(schema.missions)
        .set({
          status: "cancelled",
          closedTx: txHash,
          closedAt: await ctx.getBlockTime(log.blockNumber),
          updatedAt: new Date(),
        })
        .where(missionKey(log.args.missionId))
      return
    }

    if (isEvent(log, missionVaultAbi, "RewardClaimed")) {
      await db
        .update(schema.missionEntries)
        .set({ claimed: true, claimedTx: txHash })
        .where(entryKey(log.args.missionId, log.args.account))
      return
    }

    // ── USD flows: one vault_flows row per event, aggregates recomputed from the rows ──
    const flow = async (
      kind: VaultFlowKind,
      amount: bigint,
      extra: Partial<Pick<VaultFlowInsert, "missionShare" | "studioShare" | "creatorShare" | "protocolShare" | "counterparty" | "ref">> = {}
    ) => {
      await db
        .insert(schema.vaultFlows)
        .values({
          txHash,
          logIndex: log.logIndex,
          vault,
          kind,
          amount,
          ...extra,
          blockNumber: log.blockNumber,
          at: await ctx.getBlockTime(log.blockNumber),
        })
        .onConflictDoNothing()
      await recomputeVaultTotals(db, vault)
    }

    if (isEvent(log, missionVaultAbi, "RevenueSplit")) {
      const a = log.args
      await flow("revenue", a.amount, {
        missionShare: a.missionShare,
        studioShare: a.studioShare,
        creatorShare: a.creatorShare,
        protocolShare: a.protocolShare,
      })
      return
    }
    if (isEvent(log, missionVaultAbi, "Funded")) {
      await flow("fund", log.args.amount, { counterparty: normAddress(log.args.from) })
      return
    }
    if (isEvent(log, missionVaultAbi, "StudioFunded")) {
      await flow("studio_fund", log.args.amount, { counterparty: normAddress(log.args.from) })
      return
    }
    if (isEvent(log, missionVaultAbi, "StudioDrawn")) {
      await flow("studio_draw", log.args.amount, { ref: log.args.ref })
      return
    }
    if (isEvent(log, missionVaultAbi, "CreatorClaimed")) {
      await flow("creator_claim", log.args.amount, { counterparty: normAddress(log.args.creator) })
      return
    }
    if (isEvent(log, missionVaultAbi, "ProtocolClaimed")) {
      await flow("protocol_claim", log.args.amount, { counterparty: normAddress(log.args.treasury) })
    }
  },
})

type VaultFlowKind = (typeof schema.vaultFlowKind.enumValues)[number]
type VaultFlowInsert = typeof schema.vaultFlows.$inferInsert

/** Rewrites every mission_vaults aggregate from its vault_flows rows (idempotent, order-independent). */
export async function recomputeVaultTotals(db: DbTx | Db, vault: Address) {
  const f = schema.vaultFlows
  const sum = (col: SQL, kind: VaultFlowKind) =>
    sql`(select coalesce(sum(${col}), 0) from ${f} where ${f.vault} = ${vault} and ${f.kind} = ${kind})`
  await db
    .update(schema.missionVaults)
    .set({
      totalRevenue: sum(sql`${f.amount}`, "revenue"),
      revenueMissions: sum(sql`${f.missionShare}`, "revenue"),
      revenueStudio: sum(sql`${f.studioShare}`, "revenue"),
      revenueCreator: sum(sql`${f.creatorShare}`, "revenue"),
      revenueProtocol: sum(sql`${f.protocolShare}`, "revenue"),
      totalFunded: sum(sql`${f.amount}`, "fund"),
      studioFunded: sum(sql`${f.amount}`, "studio_fund"),
      studioDrawn: sum(sql`${f.amount}`, "studio_draw"),
      creatorPaid: sum(sql`${f.amount}`, "creator_claim"),
      protocolPaid: sum(sql`${f.amount}`, "protocol_claim"),
    })
    .where(eq(schema.missionVaults.vault, vault))
}
