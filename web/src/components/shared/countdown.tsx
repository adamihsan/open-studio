import { useEffect, useState } from "react"
import { cn } from "@/lib/utils"

export interface CountdownParts {
  days: number
  hours: number
  minutes: number
  seconds: number
  totalMs: number
  done: boolean
}

function partsUntil(target: number, now: number): CountdownParts {
  const totalMs = Math.max(0, target - now)
  const s = Math.floor(totalMs / 1000)
  return {
    days: Math.floor(s / 86400),
    hours: Math.floor((s % 86400) / 3600),
    minutes: Math.floor((s % 3600) / 60),
    seconds: s % 60,
    totalMs,
    done: totalMs === 0,
  }
}

function toMs(to: Date | number | string | bigint): number {
  if (to instanceof Date) return to.getTime()
  if (typeof to === "bigint") return Number(to) * 1000 // unix seconds (on-chain)
  if (typeof to === "number") return to < 1e12 ? to * 1000 : to // seconds or ms
  return new Date(to).getTime()
}

/** Ticks every second until `to`. Accepts Date, ISO string, ms, unix seconds (number or bigint). */
export function useCountdown(
  to: Date | number | string | bigint | null | undefined
): CountdownParts | null {
  const target = to === null || to === undefined ? null : toMs(to)
  const [now, setNow] = useState<number | null>(null) // null during SSR: avoids hydration mismatch
  useEffect(() => {
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(id)
  }, [])
  if (target === null || now === null) return null
  return partsUntil(target, now)
}

const pad = (n: number) => String(n).padStart(2, "0")

/**
 *   <Countdown to={deadline} />                 // 2d 04:12:09
 *   <Countdown to={endsAt} endedLabel="Ended" variant="blocks" />
 */
export function Countdown({
  to,
  endedLabel = "Ended",
  variant = "inline",
  className,
}: {
  to: Date | number | string | bigint | null | undefined
  endedLabel?: string
  variant?: "inline" | "blocks"
  className?: string
}) {
  const p = useCountdown(to)
  if (!p)
    return (
      <span
        className={cn("tabular font-mono text-muted-foreground", className)}
      >
        --:--:--
      </span>
    )
  if (p.done)
    return (
      <span
        className={cn("tabular font-mono text-muted-foreground", className)}
      >
        {endedLabel}
      </span>
    )
  if (variant === "blocks") {
    const units: Array<[number, string]> = [
      [p.days, "d"],
      [p.hours, "h"],
      [p.minutes, "m"],
      [p.seconds, "s"],
    ]
    return (
      <span className={cn("inline-flex gap-1.5", className)}>
        {units.map(([v, u]) => (
          <span
            key={u}
            className="flex min-w-11 flex-col items-center rounded-lg bg-muted px-2 py-1"
          >
            <span className="tabular font-mono text-lg font-semibold">
              {pad(v)}
            </span>
            <span className="text-[0.65rem] tracking-wider text-muted-foreground uppercase">
              {u}
            </span>
          </span>
        ))}
      </span>
    )
  }
  return (
    <span className={cn("tabular font-mono", className)}>
      {p.days > 0 ? `${p.days}d ` : ""}
      {pad(p.hours)}:{pad(p.minutes)}:{pad(p.seconds)}
    </span>
  )
}
