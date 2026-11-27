/**
 * ============================================================================
 * CHAIN INDEXER HANDLER CONTRACT (owner: foundation)
 * ============================================================================
 *
 * One handler module per feature under ./handlers/ (launch.ts = C,
 * missions.ts = E). Each exports `handler: IndexerHandler` built with `defineHandler`:
 *
 *   export const handler = defineHandler({
 *     name: "launch",
 *     sources: [
 *       // Static address (from @/contracts). Return [] while not deployed.
 *       { name: "factory", abi: launchFactoryAbi, addresses: () => factoryAddressOrEmpty() },
 *       // Dynamic addresses discovered at runtime (e.g. from rows a previous event inserted).
 *       {
 *         name: "launcher",
 *         abi: launcherAbi,
 *         events: ["Pledged", "Launched"],         // optional allowlist
 *         addresses: async ({ db }) =>
 *           (await db.select({ a: schema.characters.launcher }).from(schema.characters)).map((r) => r.a),
 *       },
 *     ],
 *     async handle(log, ctx) {
 *       if (isEvent(log, launchFactoryAbi, "CharacterCreated")) {
 *         log.args.launcher // typed from the ABI
 *         await ctx.db.insert(schema.characters).values({ ... }).onConflictDoNothing()
 *       }
 *     },
 *   })
 *
 * Guarantees / rules:
 *  - Logs are delivered in chain order (blockNumber, logIndex) and only once they have
 *    INDEXER_CONFIRMATIONS confirmations (0 on the local anvil fork, 2 on testnet), so no
 *    reorg handling is needed in handlers.
 *  - Exactly-once per (txHash, logIndex, handler): `handle` runs inside a DB transaction
 *    together with the idempotency insert into processed_logs. Write ONLY via `ctx.db`
 *    (the transaction). If `handle` throws, the transaction rolls back and the indexer
 *    retries the same log on the next tick (it will not skip it), so throw on transient
 *    errors and make sure deterministic errors cannot happen (validate, then ignore bad data).
 *  - Side effects outside the DB (enqueueing jobs via ctx.send) are at-least-once; jobs must
 *    be idempotent.
 *  - Address resolvers run before every block range. If a handler inserts a row that makes a
 *    resolver return a NEW address (e.g. a launcher created in this range), the indexer
 *    re-scans the same range for the new addresses before moving on, so a contract's events
 *    in its creation range are not missed.
 *  - A source that returns no addresses is skipped (no unfiltered getLogs).
 *  - Keep resolvers cheap (a single indexed SELECT); they run every poll.
 */
import type {
  Abi,
  Address,
  ContractEventName,
  DecodeEventLogReturnType,
  Hash,
  Log,
} from "viem"
import type { SendOptions } from "pg-boss"
import type { Db, DbTx } from "@/db/client"
import type { getPublicClient } from "@/server/chain"

export type PublicClient = ReturnType<typeof getPublicClient>

export interface SourceContext {
  db: Db
}

export interface IndexerSource<TAbi extends Abi = Abi> {
  /** Unique within the handler; used in logs. */
  name: string
  abi: TAbi
  /** Static list, or resolver for runtime-discovered addresses. */
  addresses:
    | ReadonlyArray<Address>
    | ((
        ctx: SourceContext
      ) => ReadonlyArray<Address> | Promise<ReadonlyArray<Address>>)
  /** Optional event-name allowlist. Other events from these addresses are ignored. */
  events?: ReadonlyArray<string>
}

export interface DecodedLog {
  handler: string
  source: string
  abi: Abi
  eventName: string
  args: Record<string, unknown>
  address: Address
  blockNumber: bigint
  blockHash: Hash
  transactionHash: Hash
  logIndex: number
  raw: Log
}

export interface HandlerContext {
  /** The transaction for this log. Write only through this. */
  db: DbTx
  publicClient: PublicClient
  /** Block timestamp (cached per range). */
  getBlockTime: (blockNumber: bigint) => Promise<Date>
  /** Enqueue a pg-boss job (at-least-once). */
  send: (
    name: string,
    data: object,
    options?: SendOptions
  ) => Promise<string | null>
  log: (...args: Array<unknown>) => void
}

export interface IndexerHandler {
  name: string
  sources: ReadonlyArray<IndexerSource>
  handle: (log: DecodedLog, ctx: HandlerContext) => Promise<void>
}

export function defineHandler(handler: IndexerHandler): IndexerHandler {
  return handler
}

/** Typed source helper (keeps the ABI literal type for `addresses` + `events`). */
export function defineSource<const TAbi extends Abi>(
  source: IndexerSource<TAbi> & {
    events?: ReadonlyArray<ContractEventName<TAbi>>
  }
): IndexerSource {
  return source
}

/**
 * Type guard: narrows `log.args` to the event's typed args when `log` was decoded with
 * exactly this ABI object and has this event name.
 */
export function isEvent<
  const TAbi extends Abi,
  TName extends ContractEventName<TAbi>,
>(
  log: DecodedLog,
  abi: TAbi,
  eventName: TName
): log is DecodedLog & {
  eventName: TName
  args: DecodeEventLogReturnType<TAbi, TName, Array<Hash>, Hash, true>["args"]
} {
  return log.abi === (abi as Abi) && log.eventName === eventName
}
