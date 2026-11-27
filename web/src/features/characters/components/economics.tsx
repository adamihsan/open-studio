// Owner: agent C. Economics: where the raise goes, the token split and the post-launch tax split.
// Percentages come from chain reads (useLaunchEconomics / launcher raiseSplit()); see ../economics.ts.
import { Skeleton } from "@/components/ui/skeleton"
import { TokenAmount } from "@/components/shared/token-amount"
import { cn } from "@/lib/utils"
import {
  backerPriceE18,
  BPS,
  computeRaiseSplit,
  openingPriceE18,
  pct,
  points,
  taxSplit,
  type LaunchEconomics,
  type RaiseSplit,
} from "../economics"
import { formatPrice, QUOTE_SYMBOL } from "../lib"

export const RAISE_PARTS = [
  {
    key: "pool",
    label: "Liquidity",
    detail: "Seeds the PancakeSwap V2 pool with 25% of supply; LP burned",
    color: "bg-primary",
  },
  {
    key: "studio",
    label: "Studio budget",
    detail: "Pays AI image and video generation of the character",
    color: "bg-chart-4",
  },
  {
    key: "missions",
    label: "Mission budget",
    detail: "Rewards people who post the character on X",
    color: "bg-chart-3",
  },
  {
    key: "creator",
    label: "Creator",
    detail: "Paid to the creator in the launch transaction",
    color: "bg-chart-2",
  },
  {
    key: "protocol",
    label: "Protocol",
    detail: "Protocol treasury",
    color: "bg-chart-5",
  },
] as const satisfies ReadonlyArray<{
  key: keyof RaiseSplit
  label: string
  detail: string
  color: string
}>

export function SplitBar({
  parts,
  className,
}: {
  parts: ReadonlyArray<{ weight: number; color: string; key: string }>
  className?: string
}) {
  const total = parts.reduce((a, p) => a + p.weight, 0) || 1
  return (
    <div
      className={cn(
        "flex h-1.5 w-full gap-0.5 overflow-hidden rounded-full bg-muted",
        className
      )}
    >
      {parts
        .filter((p) => p.weight > 0)
        .map((p) => (
          <div
            key={p.key}
            className={cn("h-full", p.color)}
            style={{ width: `${(p.weight / total) * 100}%` }}
          />
        ))}
    </div>
  )
}

/** Raise split for a target: the planned split (computed) or the executed one (`split`, from the chain). */
export function RaiseBreakdown({
  target,
  split,
  economics: e,
  compact,
  className,
}: {
  target: bigint | null
  /** Exact amounts (launcher raiseSplit() / RaiseDistributed). Computed from `economics` when omitted. */
  split?: RaiseSplit | null
  economics: LaunchEconomics
  compact?: boolean
  className?: string
}) {
  const s =
    split ??
    (target !== null && target > 0n && e.protocolRaiseBps !== undefined
      ? computeRaiseSplit(target, {
          ...e,
          protocolRaiseBps: e.protocolRaiseBps,
        })
      : null)
  const total = s
    ? s.pool + s.studio + s.missions + s.creator + s.protocol
    : null
  const bpsOf = (k: keyof RaiseSplit): bigint | undefined => {
    if (s && total && total > 0n) return (s[k] * BPS) / total
    switch (k) {
      case "studio":
        return e.studioRaiseBps
      case "missions":
        return e.missionRaiseBps
      case "creator":
        return e.creatorRaiseBps
      case "protocol":
        return e.protocolRaiseBps
      case "pool":
        return e.poolRaiseBps
    }
  }
  const parts = RAISE_PARTS.filter(
    (p) => p.key !== "protocol" || (bpsOf("protocol") ?? 1n) > 0n
  )
  return (
    <div className={cn("flex flex-col gap-2.5", className)}>
      <SplitBar
        parts={parts.map((p) => ({
          key: p.key,
          color: p.color,
          weight: Number(bpsOf(p.key) ?? 0n),
        }))}
      />
      <dl className="flex flex-col divide-y rounded-lg border bg-card text-sm">
        {parts.map((p) => {
          const b = bpsOf(p.key)
          return (
            <div
              key={p.key}
              className="flex items-center gap-3 px-3 py-2"
            >
              <span className={cn("size-1.5 shrink-0 rounded-full", p.color)} />
              <div className="flex min-w-0 flex-1 flex-col">
                <dt>{p.label}</dt>
                {!compact ? (
                  <span className="text-xs text-muted-foreground">
                    {p.detail}
                  </span>
                ) : null}
              </div>
              <dd className="tabular w-12 shrink-0 text-right font-mono text-xs text-muted-foreground">
                {b !== undefined ? pct(b, 1) : "…"}
              </dd>
              <dd className="w-28 shrink-0 text-right">
                {s ? (
                  <TokenAmount
                    value={s[p.key]}
                    maxFractionDigits={2}
                    symbol={QUOTE_SYMBOL}
                  />
                ) : (
                  <span className="font-mono text-muted-foreground">—</span>
                )}
              </dd>
            </div>
          )
        })}
        {s && total ? (
          <div className="flex items-center gap-3 bg-muted/40 px-3 py-2">
            <span className="size-1.5 shrink-0" />
            <dt className="flex-1 text-muted-foreground">Total raise</dt>
            <dd className="w-28 shrink-0 text-right">
              <TokenAmount
                value={total}
                maxFractionDigits={2}
                symbol={QUOTE_SYMBOL}
              />
            </dd>
          </div>
        ) : null}
      </dl>
      <p className="text-xs text-muted-foreground">
        Each slice is rounded down; the rounding dust stays in the pool.
      </p>
    </div>
  )
}

/** "Backers pay X per token = the opening pool price" (derived, so it stays true if the shares change). */
export function BackerPriceNote({
  target,
  poolQuote,
  economics: e,
  className,
}: {
  target: bigint | null
  /** The pool's quote at launch; computed from the economics when omitted. */
  poolQuote?: bigint | null
  economics: LaunchEconomics
  className?: string
}) {
  if (!target || target <= 0n) return null
  const pool =
    poolQuote ??
    (e.protocolRaiseBps !== undefined
      ? computeRaiseSplit(target, { ...e, protocolRaiseBps: e.protocolRaiseBps })
          .pool
      : null)
  const backer = backerPriceE18(target, e.backerTokens)
  const opening = pool !== null ? openingPriceE18(pool, e.poolToken) : null
  // Same price up to the rounding dust of the slices (a few wei per token).
  const equal =
    opening !== null &&
    (opening > backer ? opening - backer : backer - opening) * 1_000_000n <=
      backer
  return (
    <div className={cn("flex flex-col gap-1.5 text-sm", className)}>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">Backer price per token</span>
        <span className="font-mono">
          {formatPrice(backer)}{" "}
          <span className="text-muted-foreground">{QUOTE_SYMBOL}</span>
        </span>
      </div>
      <div className="flex items-baseline justify-between gap-3">
        <span className="text-muted-foreground">Opening pool price</span>
        <span className="font-mono">
          {opening !== null ? formatPrice(opening) : "…"}{" "}
          <span className="text-muted-foreground">{QUOTE_SYMBOL}</span>
        </span>
      </div>
      {opening !== null ? (
        <p className="text-xs text-muted-foreground">
          {equal
            ? "Backers enter at exactly the opening pool price: no presale discount for insiders, no markup for backers."
            : opening > backer
              ? "Backers pay less per token than the pool opens at."
              : "Backers pay more per token than the pool opens at."}
        </p>
      ) : null}
    </div>
  )
}

export function TokenSplit({
  economics: e,
  compact,
}: {
  economics: LaunchEconomics
  compact?: boolean
}) {
  const parts = [
    {
      key: "pool",
      label: "Pool",
      amount: e.poolToken,
      detail: "Paired with the liquidity slice of the raise",
      color: "bg-primary",
    },
    {
      key: "backers",
      label: "Backers",
      amount: e.backerTokens,
      detail: "Claimable by backers pro rata to their pledge",
      color: "bg-chart-2",
    },
    {
      key: "reserve",
      label: "Mission reserve",
      amount: e.missionReserve,
      detail: "Held by the Mission Vault, pays mission winners",
      color: "bg-chart-3",
    },
  ]
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">Token supply</span>
        <span className="font-mono text-xs text-muted-foreground">
          <TokenAmount value={e.totalSupply} compact={false} maxFractionDigits={0} />
        </span>
      </div>
      <SplitBar
        parts={parts.map((p) => ({
          key: p.key,
          color: p.color,
          weight: Number(p.amount / 10n ** 18n),
        }))}
      />
      <dl className="flex flex-col gap-1.5">
        {parts.map((p) => (
          <div key={p.key} className="flex items-start gap-2 text-sm">
            <span
              className={cn("mt-1.5 size-1.5 shrink-0 rounded-full", p.color)}
            />
            <dt className="w-32 shrink-0">{p.label}</dt>
            <dd className="tabular w-12 shrink-0 font-mono text-muted-foreground">
              {pct((p.amount * BPS) / e.totalSupply, 1)}
            </dd>
            {!compact ? (
              <dd className="hidden min-w-0 text-muted-foreground sm:block">
                {p.detail}
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    </div>
  )
}

export function TaxSplit({
  economics: e,
  compact,
}: {
  economics: LaunchEconomics
  compact?: boolean
}) {
  if (e.protocolRevenueBps === undefined) {
    return <Skeleton className="h-16 w-full" />
  }
  const t = taxSplit({ ...e, protocolRevenueBps: e.protocolRevenueBps })
  const parts = [
    { key: "creator", label: "Creator", v: t.creator, color: "bg-chart-2" },
    { key: "studio", label: "Studio", v: t.studio, color: "bg-chart-4" },
    { key: "missions", label: "Missions", v: t.missions, color: "bg-chart-3" },
    { key: "protocol", label: "Protocol", v: t.protocol, color: "bg-chart-5" },
    { key: "lp", label: "Liquidity", v: t.lp, color: "bg-primary" },
  ].filter((p) => p.v > 0.0001)
  return (
    <div className="flex flex-col gap-2.5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">Trading tax</span>
        <span className="font-mono text-xs text-muted-foreground">
          {pct(e.buyTaxBps, 1)} buy · {pct(e.sellTaxBps, 1)} sell · {e.taxDays}{" "}
          days
        </span>
      </div>
      <SplitBar
        parts={parts.map((p) => ({
          key: p.key,
          color: p.color,
          weight: p.v,
        }))}
      />
      <dl className="flex flex-wrap gap-x-5 gap-y-1.5">
        {parts.map((p) => (
          <div key={p.key} className="flex items-center gap-2 text-sm">
            <span className={cn("size-1.5 shrink-0 rounded-full", p.color)} />
            <dt>{p.label}</dt>
            <dd className="tabular font-mono text-muted-foreground">
              {points(p.v)}
            </dd>
          </div>
        ))}
      </dl>
      {!compact ? (
        <p className="text-xs text-muted-foreground">
          Points of every trade. Everything except the liquidity share goes to
          the character&apos;s Mission Vault, which splits it on-chain when the
          tax is collected.
        </p>
      ) : null}
    </div>
  )
}

/** Token split + tax split (no target): sidebars and token facts. */
export function EconomicsSummary({
  economics,
  className,
  compact,
}: {
  economics: LaunchEconomics
  className?: string
  compact?: boolean
}) {
  return (
    <div className={cn("flex flex-col gap-5", className)}>
      <TokenSplit economics={economics} compact={compact} />
      <TaxSplit economics={economics} compact={compact} />
    </div>
  )
}
