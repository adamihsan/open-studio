/**
 * Shared column types. Use these instead of raw numeric/text for chain data.
 *   uint256("raised")  -> numeric(78,0) in Postgres, `bigint` in TS.
 *   address("creator") -> text, always stored lowercase, typed as viem `Address`.
 *   txHash("tx_hash")  -> text, lowercase `0x...` 32-byte hash.
 */
import { sql } from "drizzle-orm"
import { customType } from "drizzle-orm/pg-core"
import type { Address, Hash } from "viem"

export const uint256 = customType<{ data: bigint; driverData: string }>({
  dataType() {
    return "numeric(78, 0)"
  },
  toDriver(value) {
    return value.toString()
  },
  fromDriver(value) {
    return BigInt(value)
  },
})

export const address = customType<{ data: Address; driverData: string }>({
  dataType() {
    return "text"
  },
  toDriver(value) {
    return value.toLowerCase()
  },
  fromDriver(value) {
    return value as Address
  },
})

export const txHash = customType<{ data: Hash; driverData: string }>({
  dataType() {
    return "text"
  },
  toDriver(value) {
    return value.toLowerCase()
  },
  fromDriver(value) {
    return value as Hash
  },
})

/** Normalize an address for comparisons / where-clauses on `address()` columns. */
export function normAddress(a: string): Address {
  return a.toLowerCase() as Address
}

/** Signed variant for deltas (same numeric(78,0) storage; Postgres numeric is signed). */
export const int256 = uint256

/**
 * SQL zero default for uint256/int256 columns: `.default(ZERO)`.
 * (A bigint literal like `.default(0n)` breaks drizzle-kit's JSON snapshot.)
 */
export const ZERO = sql`0`
