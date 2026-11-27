/**
 * Server-only Drizzle client (node-postgres). Usage:
 *   import { db, schema } from "@/db/client"
 *   await db.select().from(schema.characters)
 * Transactions: `await db.transaction(async (tx) => { ... })`. Type for either: `DbOrTx`.
 */
import "@tanstack/react-start/server-only"
import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres"
import pg from "pg"
import * as schema from "./schema"
import { serverEnv } from "@/server/env"

export { schema }

export type Db = NodePgDatabase<typeof schema>
export type DbTx = Parameters<Parameters<Db["transaction"]>[0]>[0]
export type DbOrTx = Db | DbTx

const g = globalThis as { __ospPool?: pg.Pool; __ospDb?: Db }

/** Shared pg pool (survives Vite HMR via globalThis). */
export function getPool(): pg.Pool {
  g.__ospPool ??= new pg.Pool({
    connectionString: serverEnv().DATABASE_URL,
    max: 10,
  })
  return g.__ospPool
}

export const db: Db = (g.__ospDb ??= drizzle(getPool(), { schema }))
