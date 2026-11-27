// Owner: agent C. Light SVG price chart (close prices of indexed candles), hover readout.
import { useMemo, useState } from "react"
import { cn } from "@/lib/utils"
import { LocalTime } from "@/components/shared/time"
import { useNow } from "@/hooks/use-hydrated"
import { formatPrice } from "../lib"
import type { Candle } from "../types"

const W = 1000
const H = 260
const PAD_Y = 16

export function PriceChart({
  candles,
  livePriceE18,
  className,
}: {
  candles: Array<Candle>
  /** Current pool price, appended as the last point so the chart ends at "now". */
  livePriceE18?: bigint
  className?: string
}) {
  const now = useNow(5_000)
  const points = useMemo(() => {
    const pts = candles.map((c) => ({
      t: new Date(c.t).getTime(),
      v: Number(BigInt(c.close)) / 1e18,
      volume: BigInt(c.volume),
    }))
    if (livePriceE18 !== undefined && now !== null) {
      const v = Number(livePriceE18) / 1e18
      const last = pts.at(-1)
      if (
        !last ||
        Math.abs(last.v - v) / Math.max(v, 1e-30) > 1e-9 ||
        now - last.t > 5_000
      )
        pts.push({ t: now, v, volume: 0n })
    }
    return pts
  }, [candles, livePriceE18, now])
  const [hover, setHover] = useState<number | null>(null)

  if (points.length === 0) return null

  const vs = points.map((p) => p.v)
  let min = Math.min(...vs)
  let max = Math.max(...vs)
  const high = max
  if (max === min) {
    min = min * 0.98
    max = max * 1.02 || 1
  }
  const t0 = points[0].t
  const t1 = points.at(-1)!.t
  const span = Math.max(t1 - t0, 1)
  const x = (t: number) => (points.length === 1 ? W / 2 : ((t - t0) / span) * W)
  const y = (v: number) =>
    PAD_Y + (1 - (v - min) / (max - min)) * (H - PAD_Y * 2)

  const line = points
    .map(
      (p, i) =>
        `${i === 0 ? "M" : "L"}${x(p.t).toFixed(1)},${y(p.v).toFixed(1)}`
    )
    .join(" ")
  const area =
    points.length > 1
      ? `${line} L${x(t1).toFixed(1)},${H} L${x(t0).toFixed(1)},${H} Z`
      : ""
  const first = points[0].v
  const last = points.at(-1)!.v
  const up = last >= first
  const hp = hover !== null ? points[hover] : null

  return (
    <div className={cn("relative flex flex-col gap-2", className)}>
      <div className="flex items-baseline justify-between gap-3 text-xs text-muted-foreground">
        <span className="tabular font-mono">
          {hp ? (
            <>
              <span className="text-foreground">
                {formatPrice(BigInt(Math.round(hp.v * 1e18)))}
              </span>{" "}
              USD ·{" "}
              <LocalTime at={hp.t} />
            </>
          ) : (
            <>
              <span className={up ? "text-success" : "text-destructive"}>
                {first > 0
                  ? `${up ? "+" : ""}${(((last - first) / first) * 100).toFixed(2)}%`
                  : "—"}
              </span>{" "}
              over the range
            </>
          )}
        </span>
        <span className="tabular font-mono">
          {formatPrice(BigInt(Math.round(high * 1e18)))} high
        </span>
      </div>
      <div className="relative h-48 w-full sm:h-60">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          preserveAspectRatio="none"
          className="size-full touch-none"
          role="img"
          aria-label="Price chart"
          onPointerLeave={() => setHover(null)}
          onPointerMove={(e) => {
            const r = e.currentTarget.getBoundingClientRect()
            const t = t0 + ((e.clientX - r.left) / r.width) * span
            let best = 0
            for (let i = 1; i < points.length; i++)
              if (Math.abs(points[i].t - t) < Math.abs(points[best].t - t))
                best = i
            setHover(best)
          }}
        >
          <defs>
            <linearGradient id="osp-price-fill" x1="0" x2="0" y1="0" y2="1">
              <stop offset="0%" stopColor="var(--primary)" stopOpacity="0.14" />
              <stop offset="100%" stopColor="var(--primary)" stopOpacity="0" />
            </linearGradient>
          </defs>
          {[0.25, 0.5, 0.75].map((f) => (
            <line
              key={f}
              x1={0}
              x2={W}
              y1={H * f}
              y2={H * f}
              stroke="var(--border)"
              strokeWidth={1}
              vectorEffect="non-scaling-stroke"
            />
          ))}
          {area ? <path d={area} fill="url(#osp-price-fill)" /> : null}
          {points.length > 1 ? (
            <path
              d={line}
              fill="none"
              stroke="var(--primary)"
              strokeWidth={1.5}
              strokeLinejoin="round"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
          {hp ? (
            <line
              x1={x(hp.t)}
              x2={x(hp.t)}
              y1={0}
              y2={H}
              stroke="var(--muted-foreground)"
              strokeOpacity={0.5}
              strokeDasharray="3 3"
              vectorEffect="non-scaling-stroke"
            />
          ) : null}
        </svg>
        {hp || points.length === 1 ? (
          <span
            className="pointer-events-none absolute size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-primary ring-2 ring-background"
            style={{
              left: `${(x((hp ?? points[0]).t) / W) * 100}%`,
              top: `${(y((hp ?? points[0]).v) / H) * 100}%`,
            }}
          />
        ) : null}
      </div>
      <div className="flex justify-between font-mono text-[0.7rem] text-muted-foreground">
        <span>
          <LocalTime at={t0} options={{ hour: "numeric", minute: "2-digit" }} />
        </span>
        <span>
          <LocalTime at={t1} options={{ hour: "numeric", minute: "2-digit" }} />
        </span>
      </div>
    </div>
  )
}
