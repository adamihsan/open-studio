// Media frame for a generation in any state: queued/running (progress), failed, done.
import { useEffect, useState } from "react"
import { AlertCircleIcon, FilmIcon, ImageIcon } from "lucide-react"
import { PlaceholderArt } from "@/components/shared/placeholder-art"
import { cn } from "@/lib/utils"
import type { GenerationDto } from "../types"

/** aspect-ratio box; with `maxHeight` the width shrinks so the box never exceeds it. */
export function ratioStyle(
  aspectRatio: string,
  maxHeight?: string
): React.CSSProperties {
  const [w0, h0] = aspectRatio.split(":").map(Number)
  const [w, h] = w0 && h0 ? [w0, h0] : [1, 1]
  return {
    aspectRatio: `${w} / ${h}`,
    ...(maxHeight
      ? { width: `min(100%, calc(${maxHeight} * ${w} / ${h}))` }
      : {}),
  }
}

export function isVideoOutput(g: Pick<GenerationDto, "outputContentType">) {
  return !!g.outputContentType?.startsWith("video/")
}

const STAGE_LABEL: Record<string, string> = {
  queued: "Queued",
  directing: "Directing the scene",
  composing: "Composing the character",
  animating: "Animating",
  saving: "Saving",
  done: "Done",
}

export function stageLabel(g: GenerationDto) {
  if (g.status === "queued") return "Queued"
  if (g.kind === "image" && g.stage === "composing") return "Generating"
  return STAGE_LABEL[g.stage] ?? "Working"
}

/** Elapsed seconds since a timestamp, ticking. */
function useElapsed(iso: string, active: boolean) {
  const [now, setNow] = useState<number | null>(null)
  useEffect(() => {
    setNow(Date.now())
    if (!active) return
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [active])
  if (now === null) return 0
  return Math.max(0, Math.round((now - new Date(iso).getTime()) / 1000))
}

export function GenerationMedia({
  g,
  className,
  controls = true,
  rounded = "rounded-lg",
  maxHeight,
}: {
  g: GenerationDto
  className?: string
  controls?: boolean
  rounded?: string
  /** CSS length; keeps tall media within it (e.g. "70dvh"). */
  maxHeight?: string
}) {
  const active = g.status === "queued" || g.status === "running"
  const elapsed = useElapsed(g.createdAt, active)
  const frame = cn(
    "ring-hairline relative w-full overflow-hidden bg-muted",
    rounded,
    className
  )

  if (g.status === "succeeded" && g.outputUrl) {
    return (
      <div className={frame} style={ratioStyle(g.aspectRatio, maxHeight)}>
        {isVideoOutput(g) ? (
          <video
            key={g.outputUrl}
            src={g.outputUrl}
            poster={g.stillUrl ?? undefined}
            controls={controls}
            autoPlay
            muted
            loop
            playsInline
            className="size-full object-contain"
          />
        ) : (
          <img
            src={g.outputUrl}
            alt={g.prompt}
            className="size-full object-contain"
            loading="lazy"
          />
        )}
      </div>
    )
  }

  if (g.status === "failed") {
    return (
      <div
        className={cn(frame, "flex items-center justify-center")}
        style={ratioStyle(g.aspectRatio, maxHeight)}
      >
        <div className="absolute inset-0 opacity-30 grayscale">
          <PlaceholderArt seed={g.id} />
        </div>
        <div className="relative flex max-w-xs flex-col items-center gap-2 px-6 text-center">
          <AlertCircleIcon className="size-5 text-destructive" />
          <p className="text-sm font-medium">Generation failed</p>
          <p className="text-xs text-muted-foreground">
            {g.error ?? "Something went wrong."} Nothing was charged to the
            studio budget.
          </p>
        </div>
      </div>
    )
  }

  // queued / running
  const Icon = g.kind === "video" ? FilmIcon : ImageIcon
  return (
    <div
      className={cn(frame, "flex items-center justify-center")}
      style={ratioStyle(g.aspectRatio, maxHeight)}
    >
      {g.stillUrl ? (
        <img
          src={g.stillUrl}
          alt=""
          className="absolute inset-0 size-full object-contain opacity-70"
        />
      ) : (
        <div className="absolute inset-0 animate-pulse opacity-40 blur-xl">
          <PlaceholderArt seed={g.id} />
        </div>
      )}
      <div className="relative flex flex-col items-center gap-2 rounded-lg bg-background/80 px-4 py-3 text-center backdrop-blur-sm">
        <span className="flex items-center gap-2 text-sm font-medium">
          <Icon className="size-4 animate-pulse text-primary" />
          {stageLabel(g)}…
        </span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {elapsed}s{g.kind === "video" ? " · usually 1–3 min" : ""}
        </span>
        {g.kind === "video" ? <VideoSteps g={g} /> : null}
      </div>
    </div>
  )
}

function VideoSteps({ g }: { g: GenerationDto }) {
  const order = ["composing", "animating", "saving"]
  const idx = g.status === "queued" ? -1 : order.indexOf(g.stage)
  return (
    <div className="flex items-center gap-1.5" aria-hidden>
      {order.map((s, i) => (
        <span
          key={s}
          className={cn(
            "h-1 w-8 rounded-full bg-border",
            i < idx && "bg-primary",
            i === idx && "animate-pulse bg-primary/60"
          )}
        />
      ))}
    </div>
  )
}
