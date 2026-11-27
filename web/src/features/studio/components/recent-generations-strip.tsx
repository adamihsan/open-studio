// Owner: agent D (integration pass). Home "Fresh from the studio" strip: the latest public
// generations across characters (real outputs; mock ones only in local dev when nothing
// else exists, labelled "mock"). Hidden entirely when there is nothing to show.
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ArrowRightIcon, PlayIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { SectionHeader } from "@/components/shared/section-header"
import { recentGenerationsQuery } from "../functions"
import type { GenerationDto } from "../types"
import { GenerationDialog } from "./generation-dialog"
import { isVideoOutput } from "./generation-media"

export function RecentGenerationsStrip() {
  const q = useQuery(recentGenerationsQuery)
  const [open, setOpen] = useState<GenerationDto | null>(null)
  const items = q.data?.items ?? []
  if (!items.length) return null

  return (
    <section className="flex flex-col gap-4">
      <SectionHeader
        title="Fresh from the studio"
        description="Images and video fans made with these characters."
        action={
          <Button variant="ghost" size="sm" asChild>
            <Link to="/studio">
              Open studio
              <ArrowRightIcon data-icon="inline-end" />
            </Link>
          </Button>
        }
      />
      <div className="-mx-4 flex snap-x scroll-px-4 gap-3 overflow-x-auto px-4 pb-1 sm:mx-0 sm:scroll-px-0 sm:px-0 [&::-webkit-scrollbar]:hidden">
        {items.map((g) => (
          <button
            key={g.id}
            type="button"
            onClick={() => setOpen(g)}
            aria-label={`${g.kind} of ${g.character.name}: ${g.prompt}`}
            className="group/strip flex w-36 shrink-0 snap-start flex-col gap-1.5 rounded-lg text-left outline-none focus-visible:ring-3 focus-visible:ring-ring sm:w-40"
          >
            <div className="ring-hairline relative aspect-square w-full overflow-hidden rounded-md bg-muted">
              {g.outputUrl ? (
                isVideoOutput(g) ? (
                  <video
                    src={g.outputUrl}
                    poster={g.stillUrl ?? undefined}
                    muted
                    loop
                    playsInline
                    preload="metadata"
                    onMouseEnter={(e) =>
                      void e.currentTarget.play().catch(() => {})
                    }
                    onMouseLeave={(e) => e.currentTarget.pause()}
                    className="size-full object-cover transition-opacity group-hover/strip:opacity-90"
                  />
                ) : (
                  <img
                    src={g.outputUrl}
                    alt={g.prompt}
                    loading="lazy"
                    className="size-full object-cover transition-opacity group-hover/strip:opacity-90"
                  />
                )
              ) : null}
              <div className="absolute top-2 left-2 flex gap-1">
                {g.provider === "mock" ? (
                  <Badge variant="overlay">mock</Badge>
                ) : null}
                {g.kind === "video" ? (
                  <Badge variant="overlay">
                    <PlayIcon />
                    video
                  </Badge>
                ) : null}
              </div>
            </div>
            <div className="flex min-w-0 items-center justify-between gap-2 px-0.5 text-xs">
              <span className="truncate text-muted-foreground">
                {g.character.name}
              </span>
              <span className="shrink-0 font-mono text-muted-foreground">
                ${g.character.symbol}
              </span>
            </div>
          </button>
        ))}
      </div>
      <GenerationDialog
        code={open?.shareCode ?? null}
        initial={open ?? undefined}
        onOpenChange={(o) => !o && setOpen(null)}
      />
    </section>
  )
}
