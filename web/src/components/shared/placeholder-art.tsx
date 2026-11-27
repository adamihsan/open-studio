import { cn } from "@/lib/utils"

/** Deterministic 32-bit hash of a string. */
export function hashSeed(seed: string): number {
  let h = 2166136261
  for (let i = 0; i < seed.length; i++) {
    h ^= seed.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

/**
 * Generative stand-in artwork for media without an image yet (drafts, loading, demo
 * content). Same seed -> same art. Soft two-tone gradient + one simple shape.
 */
export function PlaceholderArt({
  seed,
  label,
  className,
}: {
  seed: string
  /** Optional glyph(s), e.g. a ticker initial. */
  label?: string
  className?: string
}) {
  const h = hashSeed(seed)
  const hue1 = h % 360
  const hue2 = (hue1 + 35 + ((h >> 9) % 80)) % 360
  const x = 20 + ((h >> 3) % 60)
  const y = 15 + ((h >> 7) % 50)
  const shape = h % 3

  return (
    <div
      aria-hidden
      className={cn(
        "[container-type:inline-size] relative isolate size-full overflow-hidden",
        className
      )}
      style={{
        background: `radial-gradient(circle at ${x}% ${y}%, oklch(0.86 0.09 ${hue1}) 0%, transparent 65%),
          linear-gradient(150deg, oklch(0.78 0.1 ${hue1}), oklch(0.6 0.13 ${hue2}))`,
      }}
    >
      <svg viewBox="0 0 100 100" className="absolute inset-0 size-full">
        {shape === 0 && (
          <circle
            cx={100 - x}
            cy={y + 30}
            r="24"
            fill="white"
            fillOpacity="0.28"
          />
        )}
        {shape === 1 && (
          <path
            d={`M ${x - 10} 100 Q ${100 - x} ${y} 110 100 Z`}
            fill="white"
            fillOpacity="0.24"
          />
        )}
        {shape === 2 && (
          <rect
            x={x - 10}
            y={y}
            width="40"
            height="40"
            rx="10"
            fill="white"
            fillOpacity="0.24"
            transform={`rotate(${h % 40} 50 50)`}
          />
        )}
      </svg>
      {label ? (
        <span className="absolute inset-0 flex items-center justify-center font-mono text-[clamp(0.7rem,34cqw,4.5rem)] leading-none font-medium tracking-tight text-white/90">
          {label}
        </span>
      ) : null}
    </div>
  )
}
