/**
 * Token amount helpers. Convention across the whole app:
 *   - On-chain / in DB / in server code: `bigint` base units (18 decimals unless stated).
 *   - Over the wire (server fn results, JSON, query cache, URLs): decimal *strings* of
 *     base units, e.g. "1500000000000000000". Use `toWire` / `fromWire` (or `zAmount`).
 *   - For display: `formatAmount`. For user input: `parseAmount`.
 * DB columns use `uint256()` from `@/db/columns` (numeric(78,0) <-> bigint).
 */
import { formatUnits, parseUnits } from "viem"
import { z } from "zod"

export const DEFAULT_DECIMALS = 18

/** Wire-format amount: non-negative integer string in base units. */
export type AmountString = string

export function toWire(value: bigint): AmountString {
  return value.toString()
}

export function fromWire(value: AmountString | bigint | number): bigint {
  if (typeof value === "bigint") return value
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value))
      throw new Error(`Unsafe integer amount: ${value}`)
    return BigInt(value)
  }
  if (!/^-?\d+$/.test(value)) throw new Error(`Invalid amount string: ${value}`)
  return BigInt(value)
}

/** zod: accepts a base-unit integer string (or bigint) and yields a bigint. */
export const zAmount = z
  .union([z.string().regex(/^\d+$/, "must be an integer string"), z.bigint()])
  .transform((v) => (typeof v === "bigint" ? v : BigInt(v)))

/** zod: wire-format amount string (no transform), for output schemas. */
export const zAmountString = z.string().regex(/^\d+$/)

/** Parse user-typed decimal ("1.5") into base units. Returns null if invalid. */
export function parseAmount(
  input: string,
  decimals = DEFAULT_DECIMALS
): bigint | null {
  const s = input.trim().replace(/,/g, "")
  if (!/^\d*\.?\d*$/.test(s) || s === "" || s === ".") return null
  const [, frac = ""] = s.split(".")
  if (frac.length > decimals) return null
  try {
    return parseUnits(s, decimals)
  } catch {
    return null
  }
}

export interface FormatAmountOptions {
  decimals?: number
  /** Max fraction digits shown (default 4; 2 for values >= 1000). */
  maxFractionDigits?: number
  /** Compact notation for large values: 1.2K, 3.4M. Default true. */
  compact?: boolean
  /** Optional symbol suffix, e.g. "tUSD". */
  symbol?: string
}

/** Human display for base-unit amounts: formatAmount(1500000000000000000n) -> "1.5". */
export function formatAmount(
  value: bigint | AmountString | null | undefined,
  opts: FormatAmountOptions = {}
): string {
  if (value === null || value === undefined) return "—"
  const { decimals = DEFAULT_DECIMALS, compact = true, symbol } = opts
  const v = fromWire(value)
  const negative = v < 0n
  const abs = negative ? -v : v
  const asString = formatUnits(abs, decimals)
  const asNumber = Number(asString)

  let out: string
  if (abs === 0n) {
    out = "0"
  } else if (compact && asNumber >= 1_000_000) {
    out = new Intl.NumberFormat("en-US", {
      notation: "compact",
      maximumFractionDigits: 2,
    }).format(asNumber)
  } else {
    const maxFrac = opts.maxFractionDigits ?? (asNumber >= 1000 ? 2 : 4)
    const [int, frac = ""] = asString.split(".")
    const trimmed = frac.slice(0, maxFrac).replace(/0+$/, "")
    const intFmt = new Intl.NumberFormat("en-US").format(BigInt(int))
    out = trimmed ? `${intFmt}.${trimmed}` : intFmt
    if (out === "0" && abs > 0n)
      out = `<0.${"0".repeat(Math.max(maxFrac - 1, 0))}1`
  }
  if (negative) out = `-${out}`
  return symbol ? `${out} ${symbol}` : out
}

/** Basis points helpers (fees, splits): bps(amount, 2000) = 20%. */
export function bps(amount: bigint, basisPoints: number | bigint): bigint {
  return (amount * BigInt(basisPoints)) / 10_000n
}

/** Percentage (0-100, float) of part/whole for progress bars. */
export function percentOf(part: bigint, whole: bigint): number {
  if (whole <= 0n) return 0
  const p = Number((part * 10_000n) / whole) / 100
  return Math.min(Math.max(p, 0), 100)
}
