/**
 * Hydration-safe time display. Relative ages and local date strings depend on the
 * clock and the viewer's timezone, so they render a neutral placeholder on the server
 * and fill in right after hydration.
 *
 *   <TimeAgo at={row.createdAt} />                    // "5m" (compact) or "5m ago"
 *   <LocalTime at={mission.deadline} />               // "Nov 27, 1:14 AM"
 *   <LocalTime at={d} options={{ dateStyle: "medium" }} />
 */
import { useHydrated, useNow } from "@/hooks/use-hydrated"
import { cn } from "@/lib/utils"

type At = string | number | Date

function toDate(at: At): Date {
  if (at instanceof Date) return at
  if (typeof at === "number") return new Date(at < 1e12 ? at * 1000 : at)
  return new Date(at)
}

export function formatAge(at: At, now: number): string {
  const s = Math.max(0, Math.round((now - toDate(at).getTime()) / 1000))
  if (s < 60) return `${s}s`
  if (s < 3600) return `${Math.floor(s / 60)}m`
  if (s < 86400) return `${Math.floor(s / 3600)}h`
  return `${Math.floor(s / 86400)}d`
}

export function TimeAgo({
  at,
  suffix = false,
  className,
}: {
  at: At
  /** Append " ago" (except for "just now"). */
  suffix?: boolean
  className?: string
}) {
  const now = useNow(15_000)
  const d = toDate(at)
  let text = "—"
  if (now !== null) {
    const age = formatAge(d, now)
    text = !suffix ? age : now - d.getTime() < 60_000 ? "just now" : `${age} ago`
  }
  return (
    <time dateTime={d.toISOString()} className={cn("tabular", className)}>
      {text}
    </time>
  )
}

const DEFAULT_OPTS: Intl.DateTimeFormatOptions = {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
}

export function formatLocalTime(at: At, options: Intl.DateTimeFormatOptions = DEFAULT_OPTS) {
  return toDate(at).toLocaleString("en-US", options)
}

export function LocalTime({
  at,
  options = DEFAULT_OPTS,
  className,
}: {
  at: At
  options?: Intl.DateTimeFormatOptions
  className?: string
}) {
  const hydrated = useHydrated()
  const d = toDate(at)
  return (
    <time dateTime={d.toISOString()} className={className}>
      {hydrated ? formatLocalTime(d, options) : "—"}
    </time>
  )
}
