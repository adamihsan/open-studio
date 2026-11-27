/**
 * Hydration-safe helpers for output that differs between the server render and the
 * browser: the current time, the user's timezone/locale, the connected wallet.
 *
 *   const hydrated = useHydrated()   // false on the server and during the first client render
 *   const now = useNow(30_000)       // null until hydrated, then ticks every 30s
 *
 * Render a stable placeholder while these are false/null so the first client render
 * matches the server HTML, then the real value right after hydration.
 */
import { useEffect, useState, useSyncExternalStore } from "react"

const noopSubscribe = () => () => {}

export function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  )
}

export function useNow(intervalMs = 30_000): number | null {
  const hydrated = useHydrated()
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    if (!hydrated) return
    setNow(Date.now())
    const id = setInterval(() => setNow(Date.now()), intervalMs)
    return () => clearInterval(id)
  }, [hydrated, intervalMs])
  return hydrated ? (now ?? Date.now()) : null
}
