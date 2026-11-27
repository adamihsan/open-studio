// Owner: agent C. Client-safe helpers: economics constants, formatting, swap math.
import { formatAmount, fromWire } from "@/lib/amount"
import type { CharacterStatus } from "./types"

export const QUOTE_SYMBOL = "USD"
export const E18 = 10n ** 18n

/**
 * Fixed supply constants from contracts/src/CharacterEconomics.sol (also views on the factory; the
 * deploy-time shares and the minimum target are read live, see ./economics.ts).
 */
export const ECONOMICS = {
  totalSupply: 1_000_000_000n * E18,
  poolToken: 250_000_000n * E18,
  backerTokens: 500_000_000n * E18,
  missionReserve: 250_000_000n * E18,
  buyTaxBps: 300,
  sellTaxBps: 300,
  taxDays: 365,
} as const

export const STATUS_META: Record<
  CharacterStatus,
  { label: string; variant: "accent" | "success" | "muted" | "warning" }
> = {
  funding: { label: "funding", variant: "accent" },
  launched: { label: "live", variant: "success" },
  failed: { label: "missed target", variant: "muted" },
}

/** Price (quote per token, 1e18 scaled) for display: adapts precision to tiny values. */
export function formatPrice(
  priceE18: bigint | string | null | undefined
): string {
  if (priceE18 === null || priceE18 === undefined) return "—"
  const v = Number(fromWire(priceE18)) / 1e18
  if (v === 0) return "0"
  if (v >= 1) return v.toLocaleString("en-US", { maximumFractionDigits: 4 })
  // 4 significant digits; 4+ leading zeros collapse to subscript: 0.0₅2488
  const zeros = -Math.floor(Math.log10(v)) - 1
  const sig = Math.round(v * 10 ** (zeros + 4))
    .toString()
    .slice(0, 4)
    .replace(/0+$/, "")
  if (zeros >= 4) {
    const sub = String(zeros)
      .split("")
      .map((d) => SUBSCRIPT[Number(d)])
      .join("")
    return `0.0${sub}${sig || "0"}`
  }
  return `0.${"0".repeat(zeros)}${sig || "0"}`
}

const SUBSCRIPT = ["₀", "₁", "₂", "₃", "₄", "₅", "₆", "₇", "₈", "₉"]

export function marketCap(priceE18: bigint | string | null | undefined) {
  if (priceE18 === null || priceE18 === undefined) return null
  return (fromWire(priceE18) * ECONOMICS.totalSupply) / E18
}

export function formatUsd(v: bigint | string | null | undefined) {
  return formatAmount(v, { maxFractionDigits: 2 })
}

export function formatPct(n: number, digits = 1) {
  return `${n >= 0 ? "+" : ""}${n.toFixed(digits)}%`
}

/** Uniswap V2 getAmountOut with a fee in bps (PancakeSwap V2 testnet router: 20 bps, measured on the fork). */
export function getAmountOut(
  amountIn: bigint,
  reserveIn: bigint,
  reserveOut: bigint,
  feeBps = 20n
) {
  if (amountIn <= 0n || reserveIn <= 0n || reserveOut <= 0n) return 0n
  const inWithFee = amountIn * (10_000n - feeBps)
  return (inWithFee * reserveOut) / (reserveIn * 10_000n + inWithFee)
}

/** Backer allocation for a pledge: pledge / target of the 500M backer tranche. */
export function projectedTokens(pledge: bigint, target: bigint) {
  if (target <= 0n) return 0n
  return (pledge * ECONOMICS.backerTokens) / target
}
