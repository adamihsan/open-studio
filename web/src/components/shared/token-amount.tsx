import { formatAmount, type FormatAmountOptions } from "@/lib/amount"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { formatUnits } from "viem"
import { cn } from "@/lib/utils"

/**
 * Display a base-unit amount (bigint or wire string). Hover shows the exact value.
 *   <TokenAmount value={raised} symbol="tUSD" />
 */
export function TokenAmount({
  value,
  symbol,
  decimals = 18,
  compact,
  maxFractionDigits,
  className,
}: {
  value: bigint | string | null | undefined
  symbol?: string
  className?: string
} & Pick<FormatAmountOptions, "decimals" | "compact" | "maxFractionDigits">) {
  if (value === null || value === undefined) {
    return (
      <span
        className={cn("tabular font-mono text-muted-foreground", className)}
      >
        —
      </span>
    )
  }
  const text = formatAmount(value, { decimals, compact, maxFractionDigits })
  const exact = formatUnits(BigInt(value), decimals)
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span className={cn("tabular font-mono whitespace-nowrap", className)}>
          {text}
          {symbol ? (
            <span className="ml-1 text-muted-foreground">{symbol}</span>
          ) : null}
        </span>
      </TooltipTrigger>
      <TooltipContent>
        <span className="font-mono">
          {exact} {symbol}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}
