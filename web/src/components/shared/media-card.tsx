import { Link, type LinkProps } from "@tanstack/react-router"
import { PlayIcon } from "lucide-react"
import { useState } from "react"
import { cn } from "@/lib/utils"
import { PlaceholderArt } from "./placeholder-art"

const aspects = {
  portrait: "aspect-[4/5]",
  square: "aspect-square",
  landscape: "aspect-video",
  tall: "aspect-[9/16]",
} as const

/** Image / video / generated placeholder, filling its box. Used by MediaCard and ListRow. */
export function MediaThumb({
  src,
  kind = "image",
  seed,
  label,
  className,
}: {
  src?: string | null
  kind?: "image" | "video"
  seed: string
  label?: string
  className?: string
}) {
  const [failed, setFailed] = useState(false)
  const show = !!src && !failed
  return (
    <div
      className={cn(
        "ring-hairline relative overflow-hidden bg-muted",
        className
      )}
    >
      {show && kind === "image" ? (
        <img
          src={src}
          alt=""
          loading="lazy"
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      ) : show && kind === "video" ? (
        <video
          src={src}
          muted
          loop
          playsInline
          autoPlay
          onError={() => setFailed(true)}
          className="size-full object-cover"
        />
      ) : (
        <PlaceholderArt seed={seed} label={label} />
      )}
      {kind === "video" && !show ? (
        <span className="absolute inset-0 m-auto flex size-9 items-center justify-center rounded-full bg-black/40 text-white">
          <PlayIcon className="size-4" />
        </span>
      ) : null}
    </div>
  )
}

/**
 * Media tile: artwork on top, quiet caption below (title, mono subtitle, optional meta).
 * Hover = subtle background tint, no lift. Without `src` it renders PlaceholderArt(seed).
 *
 *   <MediaCard src={g.outputUrl} seed={g.id} title="Mochi in Tokyo" subtitle="$MOCHI · image"
 *     badge={<Badge variant="overlay">video</Badge>} meta={<span>2m ago</span>}
 *     link={{ to: "/c/$launcher", params: { launcher } }} />
 */
export function MediaCard({
  src,
  kind = "image",
  seed,
  placeholderLabel,
  title,
  subtitle,
  badge,
  meta,
  footer,
  aspect = "square",
  link,
  onClick,
  className,
}: {
  src?: string | null
  kind?: "image" | "video"
  seed?: string
  placeholderLabel?: string
  title?: React.ReactNode
  subtitle?: React.ReactNode
  /** Overlay at the artwork's top-left (use Badge variant="overlay"). */
  badge?: React.ReactNode
  /** Right side of the caption row (price, count, time). */
  meta?: React.ReactNode
  /** Extra caption content (thin progress bar, stats). */
  footer?: React.ReactNode
  aspect?: keyof typeof aspects
  link?: LinkProps
  onClick?: () => void
  className?: string
}) {
  const interactive = !!link || !!onClick
  const body = (
    <div
      className={cn(
        "group/media flex flex-col gap-2.5 rounded-lg p-1.5 transition-colors",
        interactive && "hover:bg-muted/70",
        className
      )}
    >
      <div className="relative">
        <MediaThumb
          src={src}
          kind={kind}
          seed={seed ?? (typeof title === "string" ? title : "media")}
          label={placeholderLabel}
          className={cn("w-full rounded-md", aspects[aspect])}
        />
        {badge ? <div className="absolute top-2 left-2">{badge}</div> : null}
      </div>
      {title || subtitle || meta || footer ? (
        <div className="flex flex-col gap-1.5 px-0.5 pb-0.5">
          <div className="flex items-start justify-between gap-3">
            <div className="flex min-w-0 flex-col">
              {title ? (
                <div className="truncate text-sm font-medium">{title}</div>
              ) : null}
              {subtitle ? (
                <div className="truncate font-mono text-xs text-muted-foreground">
                  {subtitle}
                </div>
              ) : null}
            </div>
            {meta ? (
              <div className="tabular shrink-0 font-mono text-xs text-muted-foreground">
                {meta}
              </div>
            ) : null}
          </div>
          {footer}
        </div>
      ) : null}
    </div>
  )

  if (link) {
    return (
      <Link
        {...link}
        className="block rounded-lg outline-none focus-visible:ring-3 focus-visible:ring-ring"
      >
        {body}
      </Link>
    )
  }
  if (onClick) {
    return (
      <button
        type="button"
        onClick={onClick}
        className="block w-full rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring"
      >
        {body}
      </button>
    )
  }
  return body
}
