// Owner: agent E (missions).
//   missions.tax-dispatch : every 5 min, calls TaxProcessor.dispatch() from the platform wallet for launched
//                           tokens whose processor holds at least TAX_DISPATCH_MIN_USD of liquidated fee quote
//                           (feeQuoteBalance(), one cheap view per token), at most once per 10 min per vault.
//   missions.snapshot-entry : first metrics snapshot of one entry, enqueued by the indexer when its Joined event
//                           is indexed (so the leaderboard is not empty until the next poll).
//   missions.poll-metrics : every minute, snapshots X metrics for open missions every X_METRICS_POLL_MINUTES
//                           (default 15) and once more right after the deadline (final), then stops. Entries that
//                           still have no metrics (e.g. joined while the snapshot job was missed) are read too.
//   missions.reconcile-index : every minute, replays the missions indexer handler from its own cursor up to the
//                           shared indexer cursor. The shared indexer may be run by a worker built before this
//                           handler existed (its ranges then skip our events); processed_logs keeps it exactly-once.
import { and, eq, isNull } from "drizzle-orm"
import { decodeEventLog, parseUnits, type Address, type Log } from "viem"
import { flapTaxProcessorAbi } from "@/contracts"
import { schema, type Db } from "@/db/client"
import { deployment } from "@/lib/chain"
import { getPublicClient } from "@/server/chain"
import { handler as missionsHandler } from "../indexer/handlers/missions"
import { serverEnv } from "@/server/env"
import { metricsPollMinutes, SNAPSHOT_ENTRY_JOB, snapshotMission } from "@/features/missions/metrics.server"
import { sendPlatformTx } from "@/features/missions/platform-tx.server"
import { getXReader } from "@/features/missions/x-provider.server"
import { defineJob } from "./define"

const DISPATCH_COOLDOWN_MS = 10 * 60_000

function dispatchThreshold(): bigint {
  return parseUnits(String(serverEnv().TAX_DISPATCH_MIN_USD), 18)
}

const RECONCILE_ID = "missions"
const RECONCILE_RANGE = 2000n

async function reconcileIndex(db: Db, log: (...a: Array<unknown>) => void) {
  if (!deployment) return
  const client = getPublicClient()
  const [main] = await db.select().from(schema.indexerCursors).where(eq(schema.indexerCursors.id, "main"))
  if (!main) return // the shared indexer has not started; it will run our handler itself
  const [state] = await db.select().from(schema.missionIndexState).where(eq(schema.missionIndexState.id, RECONCILE_ID))
  let cursor = state?.lastBlock ?? BigInt(deployment.deployBlock) - 1n
  const target = main.lastBlock
  const blockTimes = new Map<bigint, Date>()
  const getBlockTime = async (n: bigint) => {
    let t = blockTimes.get(n)
    if (!t) {
      t = new Date(Number((await client.getBlock({ blockNumber: n })).timestamp) * 1000)
      blockTimes.set(n, t)
    }
    return t
  }
  let handled = 0
  while (cursor < target) {
    const from = cursor + 1n
    const to = from + RECONCILE_RANGE - 1n < target ? from + RECONCILE_RANGE - 1n : target
    // Re-resolve after each pass so vaults discovered in this range get their events scanned too.
    const seen = new Set<string>()
    for (let pass = 0; pass < 5; pass++) {
      const sources = []
      for (const src of missionsHandler.sources) {
        const list = typeof src.addresses === "function" ? await src.addresses({ db }) : src.addresses
        sources.push({ src, addrs: new Set(list.map((a) => a.toLowerCase())) })
      }
      const fresh = [...new Set(sources.flatMap((s) => [...s.addrs]))].filter((a) => !seen.has(a))
      if (!fresh.length) break
      fresh.forEach((a) => seen.add(a))
      const raw: Array<Log> = []
      // At most 10 addresses per eth_getLogs (public BSC RPC limit, also hit through an anvil fork).
      for (let i = 0; i < fresh.length; i += 10) {
        raw.push(...(await client.getLogs({ address: fresh.slice(i, i + 10) as Array<Address>, fromBlock: from, toBlock: to })))
      }
      raw.sort((a, b) =>
        a.blockNumber === b.blockNumber ? (a.logIndex ?? 0) - (b.logIndex ?? 0) : a.blockNumber! < b.blockNumber! ? -1 : 1
      )
      for (const r of raw) {
        for (const { src, addrs } of sources) {
          if (!addrs.has(r.address.toLowerCase())) continue
          let decoded
          try {
            decoded = decodeEventLog({ abi: src.abi, data: r.data, topics: r.topics, strict: true })
          } catch {
            continue
          }
          if (!decoded.eventName || (src.events && !src.events.includes(decoded.eventName))) continue
          await db.transaction(async (tx) => {
            const inserted = await tx
              .insert(schema.processedLogs)
              .values({
                txHash: r.transactionHash!,
                logIndex: r.logIndex!,
                handler: missionsHandler.name,
                blockNumber: r.blockNumber!,
                eventName: decoded.eventName!,
              })
              .onConflictDoNothing()
              .returning({ h: schema.processedLogs.handler })
            if (!inserted.length) return
            handled++
            await missionsHandler.handle(
              {
                handler: missionsHandler.name,
                source: src.name,
                abi: src.abi,
                eventName: decoded.eventName!,
                args: (decoded.args ?? {}) as Record<string, unknown>,
                address: r.address,
                blockNumber: r.blockNumber!,
                blockHash: r.blockHash!,
                transactionHash: r.transactionHash!,
                logIndex: r.logIndex!,
                raw: r,
              },
              {
                db: tx,
                publicClient: client,
                getBlockTime,
                send: async () => null,
                log: (...a) => log("[missions:reconcile]", ...a),
              }
            )
          })
        }
      }
    }
    cursor = to
    await db
      .insert(schema.missionIndexState)
      .values({ id: RECONCILE_ID, lastBlock: cursor })
      .onConflictDoUpdate({ target: schema.missionIndexState.id, set: { lastBlock: cursor, updatedAt: new Date() } })
  }
  if (handled) log(`[missions] reconcile: replayed ${handled} missed log(s) up to block ${cursor}`)
}

export const jobs = [
  defineJob<{ vault: Address; missionId: string; account: Address }>({
    name: SNAPSHOT_ENTRY_JOB,
    queue: { retryLimit: 2, retryDelay: 30, expireInSeconds: 120 },
    async handler(job, ctx) {
      if (!getXReader()) return
      const { vault, missionId, account } = job.data
      const [m] = await ctx.db
        .select({ status: schema.missions.status, finalAt: schema.missions.finalSnapshotAt })
        .from(schema.missions)
        .where(and(eq(schema.missions.vault, vault), eq(schema.missions.missionId, BigInt(missionId))))
      if (!m || m.status !== "open" || m.finalAt) return
      const r = await snapshotMission(ctx.db, vault, BigInt(missionId), { accounts: [account] })
      ctx.log(`[missions] first metrics ${vault.slice(0, 8)}#${missionId} ${account.slice(0, 8)}: ${r.updated}/${r.entries} via ${r.source}`)
    },
  }),

  defineJob({
    name: "missions.reconcile-index",
    schedule: { cron: "* * * * *" },
    queue: { retryLimit: 0, expireInSeconds: 300 },
    async handler(_job, ctx) {
      await reconcileIndex(ctx.db, ctx.log)
    },
  }),

  defineJob({
    name: "missions.tax-dispatch",
    schedule: { cron: "*/5 * * * *" },
    queue: { retryLimit: 0, expireInSeconds: 240 },
    async handler(_job, ctx) {
      const pub = getPublicClient()
      const min = dispatchThreshold()
      const vaults = await ctx.db.select().from(schema.missionVaults)
      for (const v of vaults) {
        if (!v.taxProcessor) continue
        if (v.lastDispatchAt && Date.now() - v.lastDispatchAt.getTime() < DISPATCH_COOLDOWN_MS) continue
        try {
          const pending = await pub.readContract({
            address: v.taxProcessor,
            abi: flapTaxProcessorAbi,
            functionName: "feeQuoteBalance",
          })
          if (pending < min) continue
          const { hash } = await sendPlatformTx({
            address: v.taxProcessor,
            abi: flapTaxProcessorAbi,
            functionName: "dispatch",
            args: [],
          })
          await ctx.db
            .update(schema.missionVaults)
            .set({ lastDispatchAt: new Date(), lastDispatchTx: hash })
            .where(eq(schema.missionVaults.vault, v.vault))
          ctx.log(`[missions] dispatched tax for ${v.tokenSymbol || v.token}: ${hash}`)
        } catch (err) {
          // Record the attempt so a failing processor is not retried every tick.
          await ctx.db
            .update(schema.missionVaults)
            .set({ lastDispatchAt: new Date() })
            .where(eq(schema.missionVaults.vault, v.vault))
          ctx.log(`[missions] dispatch failed for ${v.token}:`, err instanceof Error ? err.message.slice(0, 200) : err)
        }
      }
    },
  }),

  defineJob({
    name: "missions.poll-metrics",
    schedule: { cron: "* * * * *" },
    queue: { retryLimit: 0, expireInSeconds: 300 },
    async handler(_job, ctx) {
      if (!getXReader()) return
      const intervalMs = metricsPollMinutes() * 60_000
      const now = Date.now()
      const open = await ctx.db
        .select()
        .from(schema.missions)
        .where(and(eq(schema.missions.status, "open"), isNull(schema.missions.finalSnapshotAt)))
      // Entries without any metrics yet (their first snapshot job was missed): read them now.
      const fresh = await ctx.db
        .select({ vault: schema.missionEntries.vault, missionId: schema.missionEntries.missionId })
        .from(schema.missionEntries)
        .where(isNull(schema.missionEntries.metricsAt))
        .groupBy(schema.missionEntries.vault, schema.missionEntries.missionId)
      const needsFirst = new Set(fresh.map((f) => `${f.vault}:${f.missionId}`))
      for (const m of open) {
        const ended = m.deadline.getTime() <= now
        const due =
          ended ||
          !m.metricsPolledAt ||
          now - m.metricsPolledAt.getTime() >= intervalMs ||
          needsFirst.has(`${m.vault}:${m.missionId}`)
        if (!due) continue
        try {
          const r = await snapshotMission(ctx.db, m.vault, m.missionId, { final: ended })
          ctx.log(
            `[missions] metrics ${m.vault.slice(0, 8)}#${m.missionId}${ended ? " (final)" : ""}: ${r.updated}/${r.entries} via ${r.source}`
          )
        } catch (err) {
          ctx.log(`[missions] metrics failed for ${m.vault}#${m.missionId}:`, err instanceof Error ? err.message : err)
        }
      }
    },
  }),
]
