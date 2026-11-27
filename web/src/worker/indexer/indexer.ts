/**
 * Chain indexer loop (owner: foundation). Polls getLogs in bounded block ranges from a
 * persisted cursor, waits for confirmations, decodes logs per handler source and dispatches
 * them in chain order with exactly-once semantics per (txHash, logIndex, handler).
 * Handler contract: ./types.ts.
 */
import { eq } from "drizzle-orm"
import { decodeEventLog, type Address, type Log } from "viem"
import type { PgBoss } from "pg-boss"
import { db, schema } from "@/db/client"
import { CHAIN_ENV, deployment } from "@/lib/chain"
import { serverEnv } from "@/server/env"
import { getPublicClient, serverRpcUrl } from "@/server/chain"
import type { DecodedLog, IndexerHandler, IndexerSource } from "./types"

const CURSOR_ID = "main"

interface ResolvedSource {
  handler: IndexerHandler
  source: IndexerSource
  addresses: Set<string> // lowercase
}

export interface IndexerOptions {
  handlers: ReadonlyArray<IndexerHandler>
  boss: PgBoss
  log?: (...args: Array<unknown>) => void
}

export interface RunningIndexer {
  stop: () => Promise<void>
}

const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((resolve) => {
    const t = setTimeout(resolve, ms)
    signal?.addEventListener("abort", () => {
      clearTimeout(t)
      resolve()
    })
  })

function errMsg(err: unknown): string {
  if (err instanceof Error)
    return (err as { shortMessage?: string }).shortMessage ?? err.message
  return String(err)
}

export function startIndexer({
  handlers,
  boss,
  log = console.log,
}: IndexerOptions): RunningIndexer {
  const env = serverEnv()
  const confirmations = BigInt(
    env.INDEXER_CONFIRMATIONS ?? (CHAIN_ENV === "local" ? 0 : 2)
  )
  const range = BigInt(env.INDEXER_BLOCK_RANGE)
  const pollMs = env.INDEXER_POLL_MS
  const client = getPublicClient()
  const controller = new AbortController()
  const tag = "[indexer]"

  const send = (name: string, data: object, options?: object) =>
    boss.send(name, data, options)

  async function readCursor(): Promise<bigint | null> {
    const [row] = await db
      .select()
      .from(schema.indexerCursors)
      .where(eq(schema.indexerCursors.id, CURSOR_ID))
    return row ? row.lastBlock : null
  }

  async function writeCursor(block: bigint) {
    await db
      .insert(schema.indexerCursors)
      .values({ id: CURSOR_ID, lastBlock: block })
      .onConflictDoUpdate({
        target: schema.indexerCursors.id,
        set: { lastBlock: block, updatedAt: new Date() },
      })
  }

  async function resolveSources(): Promise<Array<ResolvedSource>> {
    const out: Array<ResolvedSource> = []
    for (const handler of handlers) {
      for (const source of handler.sources) {
        const list =
          typeof source.addresses === "function"
            ? await source.addresses({ db })
            : source.addresses
        out.push({
          handler,
          source,
          addresses: new Set(list.map((a) => a.toLowerCase())),
        })
      }
    }
    return out
  }

  function allAddresses(sources: Array<ResolvedSource>): Set<string> {
    const s = new Set<string>()
    for (const r of sources) for (const a of r.addresses) s.add(a)
    return s
  }

  async function fetchLogs(
    addresses: Array<string>,
    fromBlock: bigint,
    toBlock: bigint
  ) {
    const logs: Array<Log> = []
    // Keep address lists bounded per request: public BSC RPCs (and an anvil fork forwarding to one)
    // reject eth_getLogs with more than 10 addresses.
    for (let i = 0; i < addresses.length; i += 10) {
      const chunk = addresses.slice(i, i + 10) as Array<Address>
      logs.push(
        ...(await client.getLogs({ address: chunk, fromBlock, toBlock }))
      )
    }
    return logs
  }

  function decodeFor(
    raw: Log,
    sources: Array<ResolvedSource>
  ): Array<DecodedLog> {
    const out: Array<DecodedLog> = []
    const addr = raw.address.toLowerCase()
    for (const r of sources) {
      if (!r.addresses.has(addr)) continue
      try {
        const decoded = decodeEventLog({
          abi: r.source.abi,
          data: raw.data,
          topics: raw.topics,
          strict: true,
        })
        if (!decoded.eventName) continue
        if (r.source.events && !r.source.events.includes(decoded.eventName))
          continue
        out.push({
          handler: r.handler.name,
          source: r.source.name,
          abi: r.source.abi,
          eventName: decoded.eventName,
          args: (decoded.args ?? {}) as Record<string, unknown>,
          address: raw.address,
          blockNumber: raw.blockNumber!,
          blockHash: raw.blockHash!,
          transactionHash: raw.transactionHash!,
          logIndex: raw.logIndex!,
          raw,
        })
      } catch {
        // Not an event of this ABI (or anonymous / malformed): ignore for this source.
      }
    }
    return out
  }

  async function processRange(fromBlock: bigint, toBlock: bigint) {
    const blockTimes = new Map<bigint, Date>()
    const getBlockTime = async (n: bigint) => {
      let t = blockTimes.get(n)
      if (!t) {
        const b = await client.getBlock({ blockNumber: n })
        t = new Date(Number(b.timestamp) * 1000)
        blockTimes.set(n, t)
      }
      return t
    }

    let sources = await resolveSources()
    let pending = [...allAddresses(sources)]
    const scanned = new Set<string>()

    // Loop: newly discovered addresses (from rows inserted while handling this range)
    // get the same range re-scanned so their creation-range events are not missed.
    for (let pass = 0; pending.length > 0 && pass < 10; pass++) {
      pending.forEach((a) => scanned.add(a))
      const raw = await fetchLogs(pending, fromBlock, toBlock)
      raw.sort((a, b) =>
        a.blockNumber === b.blockNumber
          ? (a.logIndex ?? 0) - (b.logIndex ?? 0)
          : a.blockNumber! < b.blockNumber!
            ? -1
            : 1
      )
      for (const r of raw) {
        for (const decoded of decodeFor(r, sources)) {
          const handler = handlers.find((h) => h.name === decoded.handler)!
          await db.transaction(async (tx) => {
            const inserted = await tx
              .insert(schema.processedLogs)
              .values({
                txHash: decoded.transactionHash,
                logIndex: decoded.logIndex,
                handler: decoded.handler,
                blockNumber: decoded.blockNumber,
                eventName: decoded.eventName,
              })
              .onConflictDoNothing()
              .returning({ h: schema.processedLogs.handler })
            if (inserted.length === 0) return // already handled
            await handler.handle(decoded, {
              db: tx,
              publicClient: client,
              getBlockTime,
              send,
              log: (...args) => log(`[indexer:${handler.name}]`, ...args),
            })
          })
        }
      }
      sources = await resolveSources()
      pending = [...allAddresses(sources)].filter((a) => !scanned.has(a))
    }
  }

  async function initialCursor(head: bigint): Promise<bigint> {
    if (env.INDEXER_START_BLOCK !== undefined)
      return env.INDEXER_START_BLOCK - 1n
    if (deployment?.deployBlock) {
      log(`${tag} starting from deployment block ${deployment.deployBlock}`)
      return BigInt(deployment.deployBlock) - 1n
    }
    log(
      `${tag} no cursor, no INDEXER_START_BLOCK and no deployment: starting at head ${head}`
    )
    return head
  }

  let lastError = ""
  let idleNoted = false

  async function tick(): Promise<boolean> {
    const head = await client.getBlockNumber()
    const safe = head - confirmations
    let cursor = await readCursor()
    if (cursor === null) {
      cursor = await initialCursor(safe)
      await writeCursor(cursor)
    }
    if (cursor > safe + 64n) {
      // Chain was reset (e.g. local anvil fork restarted at a lower block).
      log(
        `${tag} cursor ${cursor} is ahead of chain head ${head}; resetting to ${safe}`
      )
      cursor = safe
      await writeCursor(cursor)
    }
    if (cursor >= safe) return false

    const from = cursor + 1n
    const to = from + range - 1n < safe ? from + range - 1n : safe
    await processRange(from, to)
    await writeCursor(to)
    return to < safe // more to catch up
  }

  const loop = (async () => {
    log(
      `${tag} started (rpc ${serverRpcUrl()}, chain env ${CHAIN_ENV}, deployment ${deployment ? "found" : "none"}, confirmations ${confirmations}, range ${range}, poll ${pollMs}ms, ${handlers.reduce((n, h) => n + h.sources.length, 0)} sources)`
    )
    let backoff = pollMs
    while (!controller.signal.aborted) {
      try {
        const more = await tick()
        if (lastError) log(`${tag} recovered`)
        lastError = ""
        idleNoted = false
        backoff = pollMs
        if (!more) await sleep(pollMs, controller.signal)
      } catch (err) {
        const msg = errMsg(err)
        if (msg !== lastError) {
          log(`${tag} error (will retry with backoff): ${msg}`)
          lastError = msg
        } else if (!idleNoted) {
          log(`${tag} still failing; retrying quietly`)
          idleNoted = true
        }
        await sleep(backoff, controller.signal)
        backoff = Math.min(backoff * 2, 30_000)
      }
    }
    log(`${tag} stopped`)
  })()

  return {
    async stop() {
      controller.abort()
      await loop
    },
  }
}

/**
 * `pnpm worker --reset-indexer` rewinds the cursor to INDEXER_START_BLOCK / the deployment
 * block and rescans. processed_logs is kept, so logs that were already handled are skipped
 * and only missed ones are applied: a safe gap repair that never double-counts.
 * For a full rebuild, point the worker at an empty database (see README).
 */
export async function resetIndexer() {
  await db
    .delete(schema.indexerCursors)
    .where(eq(schema.indexerCursors.id, CURSOR_ID))
}
