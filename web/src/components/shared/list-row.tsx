import { Link, type LinkProps } from "@tanstack/react-router"
import { cn } from "@/lib/utils"
import { MediaThumb } from "./media-card"

/**
 * Directory-style list (the default for data-dense views: characters, missions, generations,
 * ledger). A bordered container of rows; each row = thumbnail, name, mono ticker/id, one-line
 * description, and right-aligned metric columns. Hover = background tint.
 *
 *   <ListRows>
 *     <ListRow
 *       link={{ to: "/c/$launcher", params: { launcher } }}
 *       thumb={{ src: coverUrl, seed: launcher, label: "MO" }}
 *       title="Mochi the Moon Rabbit" mono="$MOCHI" badge={<Badge variant="success">live</Badge>}
 *       description="Sleepy astronaut, big dreams"
 *       metrics={[{ label: "Price", value: "0.0042" }, { label: "24h", value: "+12.4%", tone: "success" }]}
 *     />
 *   </ListRows>
 */
export function ListRows({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      role="list"
      className={cn(
        "divide-y overflow-hidden rounded-lg border bg-card",
        className
      )}
      {...props}
    />
  )
}

export interface ListMetric {
  label: React.ReactNode
  value: React.ReactNode
  tone?: "default" | "success" | "destructive" | "muted"
  /** Hide this metric below the sm breakpoint. */
  hideOnMobile?: boolean
}

export function ListRow({
  thumb,
  title,
  mono,
  badge,
  description,
  metrics = [],
  trailing,
  link,
  onClick,
  className,
}: {
  thumb?: {
    src?: string | null
    seed: string
    label?: string
    kind?: "image" | "video"
  }
  title: React.ReactNode
  /** Mono tag next to the title: ticker, id, address. */
  mono?: React.ReactNode
  badge?: React.ReactNode
  description?: React.ReactNode
  metrics?: ReadonlyArray<ListMetric>
  /** Extra right-side content (button, menu). */
  trailing?: React.ReactNode
  link?: LinkProps
  onClick?: () => void
  className?: string
}) {
  const content = (
    <div
      className={cn(
        "flex items-center gap-3 px-3 py-3 transition-colors sm:gap-4 sm:px-4",
        (link || onClick) && "hover:bg-muted/60",
        className
      )}
    >
      {thumb ? (
        <MediaThumb
          src={thumb.src}
          seed={thumb.seed}
          label={thumb.label}
          kind={thumb.kind}
          className="size-10 shrink-0 rounded-md sm:size-11"
        />
      ) : null}
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <span className="truncate text-sm font-medium">{title}</span>
          {mono ? (
            <span className="shrink-0 font-mono text-xs text-muted-foreground">
              {mono}
            </span>
          ) : null}
          {badge ? <span className="shrink-0">{badge}</span> : null}
        </div>
        {description ? (
          <div className="truncate text-xs text-muted-foreground sm:text-sm">
            {description}
          </div>
        ) : null}
      </div>
      {metrics.map((m, i) => (
        <div
          key={i}
          className={cn(
            "w-20 shrink-0 text-right sm:w-24",
            m.hideOnMobile && "hidden sm:block"
          )}
        >
          <div
            className={cn(
              "tabular truncate font-mono text-sm",
              m.tone === "success" && "text-success",
              m.tone === "destructive" && "text-destructive",
              m.tone === "muted" && "text-muted-foreground"
            )}
          >
            {m.value}
          </div>
          <div className="truncate text-[0.7rem] text-muted-foreground">
            {m.label}
          </div>
        </div>
      ))}
      {trailing ? <div className="shrink-0">{trailing}</div> : null}
    </div>
  )

  if (link) {
    return (
      <Link
        role="listitem"
        {...link}
        className="block outline-none focus-visible:bg-muted/60"
      >
        {content}
      </Link>
    )
  }
  if (onClick) {
    return (
      <button
        role="listitem"
        type="button"
        onClick={onClick}
        className="block w-full text-left outline-none focus-visible:bg-muted/60"
      >
        {content}
      </button>
    )
  }
  return <div role="listitem">{content}</div>
}
