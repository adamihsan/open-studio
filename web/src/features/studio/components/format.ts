import { formatAmount } from "@/lib/amount"

/** USD amount for studio figures: "$0.018", "$12.40" (small values keep more digits). */
export function usdLabel(
  v: string | bigint | null | undefined,
  digits?: number
) {
  if (v === null || v === undefined) return "—"
  const b = typeof v === "bigint" ? v : BigInt(v)
  const d = digits ?? (b < 10n ** 16n ? 4 : b < 10n ** 18n ? 3 : 2)
  return `$${formatAmount(b, { maxFractionDigits: d })}`
}

export function shortDateTime(iso: string) {
  return new Date(iso).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  })
}

export function errorMessage(err: unknown, fallback = "Something went wrong") {
  if (err instanceof Error && err.message) return err.message
  return fallback
}
