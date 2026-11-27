/**
 * Indexer handler registry (owner: foundation). Already wired for every feature:
 * implement the handler in your own file under ./handlers/, do not edit this list.
 * The handler contract is documented at the top of ./types.ts.
 */
import type { IndexerHandler } from "./types"
import { handler as launch } from "./handlers/launch" // C
import { handler as missions } from "./handlers/missions" // E

export const handlers: ReadonlyArray<IndexerHandler> = [
  launch,
  missions,
]
