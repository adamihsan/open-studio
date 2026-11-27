import { cn } from "@/lib/utils"

/**
 * Title block: optional mono eyebrow, medium-weight title, muted description, right-aligned
 * action slot. `as="h1"` for page titles (modest size), default h2 for sections.
 */
export function SectionHeader({
  eyebrow,
  title,
  description,
  action,
  as: Heading = "h2",
  className,
}: {
  eyebrow?: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
  as?: "h1" | "h2" | "h3"
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between",
        className
      )}
    >
      <div className="flex min-w-0 flex-col gap-1">
        {eyebrow ? (
          <div className="font-mono text-xs text-muted-foreground">
            {eyebrow}
          </div>
        ) : null}
        <Heading
          className={cn(
            "font-medium tracking-tight text-balance",
            Heading === "h1"
              ? "text-2xl sm:text-[1.75rem]"
              : Heading === "h2"
                ? "text-lg"
                : "text-base"
          )}
        >
          {title}
        </Heading>
        {description ? (
          <p className="max-w-2xl text-sm text-pretty text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {action ? (
        <div className="flex shrink-0 items-center gap-2">{action}</div>
      ) : null}
    </div>
  )
}
