import type { LucideIcon } from "lucide-react"
import { Skeleton } from "@/components/ui/skeleton"
import { cn } from "@/lib/utils"

/**
 * Quiet figure: small muted label over a mono value, optional hint.
 *   <StatTile label="Raised" value={<TokenAmount value={raised} symbol="tUSD" />} />
 * `variant="plain"` (default) has no box, for rows of figures; `variant="card"` adds a
 * hairline-bordered box for dashboards.
 */
export function StatTile({
  label,
  value,
  hint,
  icon: Icon,
  tone = "default",
  variant = "plain",
  loading,
  className,
}: {
  label: React.ReactNode
  value: React.ReactNode
  hint?: React.ReactNode
  icon?: LucideIcon
  tone?: "default" | "primary" | "success" | "destructive"
  variant?: "plain" | "card"
  loading?: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex min-w-0 flex-col gap-1",
        variant === "card" && "rounded-lg border bg-card p-4",
        className
      )}
    >
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        {Icon ? <Icon className="size-3.5 shrink-0" /> : null}
        <span className="truncate">{label}</span>
      </div>
      {loading ? (
        <Skeleton className="h-6 w-20" />
      ) : (
        <div
          className={cn(
            "tabular truncate font-mono text-lg font-medium tracking-tight",
            tone === "primary" && "text-primary",
            tone === "success" && "text-success",
            tone === "destructive" && "text-destructive"
          )}
        >
          {value}
        </div>
      )}
      {hint ? (
        <div className="truncate text-xs text-muted-foreground">{hint}</div>
      ) : null}
    </div>
  )
}
