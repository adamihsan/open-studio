// Owner: agent S. Studio drops: automatic, LLM-directed generations paid from the character's
// studio budget that anyone can pick up and post. DropsFeed is mounted on the character page
// (gallery tab) and on /studio; DropCaption / MissionLinks are reused by the detail dialog.
import { useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  PlayIcon,
  TargetIcon,
  WandSparklesIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { EmptyState } from "@/components/shared/empty-state"
import { SectionHeader } from "@/components/shared/section-header"
import { TimeAgo } from "@/components/shared/time"
import { useCopy } from "@/hooks/use-copy"
import { cn } from "@/lib/utils"
import { postDropOnXUrl } from "../config"
import { dropsQuery, openMissionsQuery, studioStatusQuery } from "../functions"
import type { GenerationDto, OpenMissionRef } from "../types"
import { XLogo } from "./generation-actions"
import { GenerationDialog } from "./generation-dialog"
import { isVideoOutput } from "./generation-media"

function fileName(g: GenerationDto) {
  const ext = g.outputUrl?.split(".").pop()?.split("?")[0] ?? "png"
  return `${g.character.symbol.toLowerCase()}-drop-${g.shareCode}.${ext}`
}

export function DropCaption({ caption }: { caption: string }) {
  const { copy, copied } = useCopy()
  return (
    <div className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2">
      <p className="min-w-0 flex-1 text-sm whitespace-pre-wrap">{caption}</p>
      <Button
        variant="ghost"
        size="icon-xs"
        aria-label="Copy caption"
        onClick={() => copy(caption, "Caption copied")}
      >
        {copied ? <CheckIcon /> : <CopyIcon />}
      </Button>
    </div>
  )
}

function MissionMenu({
  missions,
  size = "sm",
}: {
  missions: Array<OpenMissionRef>
  size?: "sm" | "xs"
}) {
  if (!missions.length) return null
  if (missions.length === 1) {
    const m = missions[0]
    return (
      <Button variant="ghost" size={size} asChild>
        <Link
          to="/missions/$vault/$missionId"
          params={{ vault: m.vault, missionId: m.missionId }}
          title={`Submit your post to "${m.title || "this mission"}"`}
        >
          <TargetIcon data-icon="inline-start" />
          Submit to mission
        </Link>
      </Button>
    )
  }
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="ghost" size={size}>
          <TargetIcon data-icon="inline-start" />
          Submit to mission
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuLabel>Open missions</DropdownMenuLabel>
        {missions.map((m) => (
          <DropdownMenuItem key={`${m.vault}:${m.missionId}`} asChild>
            <Link
              to="/missions/$vault/$missionId"
              params={{ vault: m.vault, missionId: m.missionId }}
            >
              <span className="truncate">
                {m.title || `Mission #${m.missionId}`}
              </span>
              <span className="ml-auto pl-3 text-xs text-muted-foreground">
                ends <TimeAgo at={m.deadline} />
              </span>
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Open missions of the character, as "Submit to mission" (used by the detail dialog). */
export function MissionLinks({ launcher }: { launcher: string }) {
  const q = useQuery(openMissionsQuery(launcher))
  if (!q.data?.length) return null
  return (
    <div className="flex flex-col gap-1">
      <span className="text-xs text-muted-foreground">
        Post it, then submit the post to a mission to compete for its rewards.
      </span>
      <div>
        <MissionMenu missions={q.data} />
      </div>
    </div>
  )
}

export function DropCard({
  g,
  missions,
  showCharacter,
  onOpen,
}: {
  g: GenerationDto
  missions: Array<OpenMissionRef>
  showCharacter?: boolean
  onOpen: () => void
}) {
  const { copy, copied } = useCopy()
  return (
    <article className="flex min-w-0 flex-col overflow-hidden rounded-lg border bg-card">
      <button
        type="button"
        onClick={onOpen}
        aria-label={`Drop of ${g.character.name}: ${g.prompt}`}
        className="group/drop relative aspect-square w-full overflow-hidden bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring"
      >
        {g.outputUrl ? (
          isVideoOutput(g) ? (
            <video
              src={g.outputUrl}
              poster={g.stillUrl ?? undefined}
              muted
              loop
              playsInline
              preload="metadata"
              onMouseEnter={(e) => void e.currentTarget.play().catch(() => {})}
              onMouseLeave={(e) => e.currentTarget.pause()}
              className="size-full object-cover transition-opacity group-hover/drop:opacity-90"
            />
          ) : (
            <img
              src={g.outputUrl}
              alt={g.prompt}
              loading="lazy"
              className="size-full object-cover transition-opacity group-hover/drop:opacity-90"
            />
          )
        ) : null}
        <div className="absolute top-2 left-2 flex gap-1">
          {g.provider === "mock" ? <Badge variant="overlay">mock</Badge> : null}
          {g.kind === "video" ? (
            <Badge variant="overlay">
              <PlayIcon />
              video
            </Badge>
          ) : null}
        </div>
      </button>
      <div className="flex min-w-0 flex-1 flex-col gap-2 p-3">
        <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
          <span className="flex min-w-0 items-center gap-1.5">
            <WandSparklesIcon className="size-3.5 shrink-0 text-primary" />
            <span className="truncate">
              {showCharacter ? (
                <>
                  {g.character.name}{" "}
                  <span className="font-mono">${g.character.symbol}</span>
                </>
              ) : (
                "Studio drop"
              )}
            </span>
          </span>
          <span className="shrink-0 font-mono tabular-nums">
            <TimeAgo at={g.createdAt} suffix />
          </span>
        </div>
        {g.caption ? (
          <p className="line-clamp-3 text-sm">{g.caption}</p>
        ) : (
          <p className="line-clamp-3 text-sm text-muted-foreground">
            {g.prompt}
          </p>
        )}
        <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
          <Button size="xs" asChild>
            <a
              href={postDropOnXUrl(g.caption ?? g.character.name)}
              target="_blank"
              rel="noreferrer"
              title="Opens X with the caption filled in. Download the media and attach it to the post."
            >
              <XLogo data-icon="inline-start" className="size-3" />
              Post on X
            </a>
          </Button>
          {g.outputUrl ? (
            <Button variant="outline" size="xs" asChild>
              <a href={g.outputUrl} download={fileName(g)}>
                <DownloadIcon data-icon="inline-start" />
                Download
              </a>
            </Button>
          ) : null}
          {g.caption ? (
            <Button
              variant="ghost"
              size="icon-xs"
              aria-label="Copy caption"
              title="Copy caption"
              onClick={() => copy(g.caption!, "Caption copied")}
            >
              {copied ? <CheckIcon /> : <CopyIcon />}
            </Button>
          ) : null}
          <div className="ml-auto">
            <MissionMenu missions={missions} size="xs" />
          </div>
        </div>
      </div>
    </article>
  )
}

/** "3 drops a day at the current budget (1 video)". */
export function CadenceLine({
  launcher,
  className,
}: {
  launcher: string
  className?: string
}) {
  const s = useQuery(studioStatusQuery(launcher))
  const t = s.data?.today
  if (!s.data) return null
  if (!s.data.launched)
    return (
      <span className={cn("text-xs text-muted-foreground", className)}>
        Drops start when {s.data.name} launches.
      </span>
    )
  if (!t) return null
  return (
    <span className={cn("text-xs text-muted-foreground", className)}>
      {t.dropsPerDay === 0
        ? "No drops: the studio budget is too low."
        : `${t.dropsPerDay} drop${t.dropsPerDay === 1 ? "" : "s"} a day at the current budget${t.videosPerDay ? ` (${t.videosPerDay} video)` : ""} · ${t.dropsToday} today`}
    </span>
  )
}

export function DropsFeed({
  launcher,
  limit = 8,
  title = "Today's drops",
  description,
  compact,
}: {
  /** One character, or all when omitted. */
  launcher?: string
  limit?: number
  title?: string
  description?: React.ReactNode
  compact?: boolean
}) {
  const q = useQuery(dropsQuery(launcher, limit))
  const [open, setOpen] = useState<GenerationDto | null>(null)
  const items = q.data?.items ?? []
  return (
    <section className="flex flex-col gap-3">
      <SectionHeader
        title={title}
        description={
          description ??
          (launcher ? (
            <CadenceLine launcher={launcher} />
          ) : (
            "Made automatically from each character's studio budget. Post one on X, then submit it to a mission."
          ))
        }
      />
      {q.isPending ? (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {Array.from({ length: compact ? 2 : 4 }).map((_, i) => (
            <Skeleton key={i} className="aspect-[3/4] w-full rounded-lg" />
          ))}
        </div>
      ) : !items.length ? (
        <EmptyState
          icon={WandSparklesIcon}
          title="No drops yet"
          description={
            launcher
              ? "The studio makes drops through the day from this character's budget. The more it raises and trades, the more drops it gets."
              : "Launched characters get automatic drops from their studio budget."
          }
        />
      ) : (
        <div
          className={cn(
            "grid grid-cols-1 gap-3 min-[420px]:grid-cols-2",
            compact ? "xl:grid-cols-3" : "lg:grid-cols-3 xl:grid-cols-4"
          )}
        >
          {items.map((g) => (
            <DropCard
              key={g.id}
              g={g}
              showCharacter={!launcher}
              missions={q.data?.missions[g.launcher] ?? []}
              onOpen={() => setOpen(g)}
            />
          ))}
        </div>
      )}
      <GenerationDialog
        code={open?.shareCode ?? null}
        initial={open ?? undefined}
        onOpenChange={(o) => !o && setOpen(null)}
      />
    </section>
  )
}
