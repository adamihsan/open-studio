// Grid tile for a generation (history, gallery). Square crop; any state.
import {
  AlertCircleIcon,
  LoaderCircleIcon,
  PlayIcon,
  WandSparklesIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { AddressAvatar, truncateAddress } from "@/components/shared/address"
import { PlaceholderArt } from "@/components/shared/placeholder-art"
import { cn } from "@/lib/utils"
import type { GenerationDto } from "../types"
import { isVideoOutput, stageLabel } from "./generation-media"
import { TimeAgo } from "@/components/shared/time"

export function GenerationTile({
  g,
  onClick,
  selected,
  showAuthor,
  showCharacter = true,
}: {
  g: GenerationDto
  onClick?: () => void
  selected?: boolean
  showAuthor?: boolean
  showCharacter?: boolean
}) {
  const active = g.status === "queued" || g.status === "running"
  return (
    <button
      type="button"
      onClick={onClick}
      aria-label={`${g.kind} of ${g.character.name}: ${g.prompt}`}
      className={cn(
        "group/tile flex w-full min-w-0 flex-col gap-2 rounded-lg p-1.5 text-left transition-colors outline-none hover:bg-muted/70 focus-visible:ring-3 focus-visible:ring-ring",
        selected && "bg-muted/70"
      )}
    >
      <div
        className={cn(
          "ring-hairline relative aspect-square w-full overflow-hidden rounded-md bg-muted",
          selected && "ring-2 ring-primary"
        )}
      >
        {g.status === "succeeded" && g.outputUrl ? (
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
              className="size-full object-cover"
            />
          ) : (
            <img
              src={g.outputUrl}
              alt={g.prompt}
              loading="lazy"
              className="size-full object-cover"
            />
          )
        ) : g.stillUrl ? (
          <img
            src={g.stillUrl}
            alt=""
            className="size-full object-cover opacity-60"
          />
        ) : (
          <div
            className={cn(
              "size-full",
              active && "animate-pulse",
              g.status === "failed" && "opacity-30 grayscale"
            )}
          >
            <PlaceholderArt seed={g.id} />
          </div>
        )}
        <div className="absolute top-2 left-2 flex gap-1">
          {g.provider === "mock" ? <Badge variant="overlay">mock</Badge> : null}
          {g.kind === "video" ? (
            <Badge variant="overlay">
              <PlayIcon />
              video
            </Badge>
          ) : null}
        </div>
        {active ? (
          <div className="absolute inset-x-2 bottom-2">
            <Badge variant="overlay">
              <LoaderCircleIcon className="animate-spin" />
              {stageLabel(g)}
            </Badge>
          </div>
        ) : g.status === "failed" ? (
          <div className="absolute inset-x-2 bottom-2">
            <Badge variant="overlay">
              <AlertCircleIcon />
              failed
            </Badge>
          </div>
        ) : null}
      </div>
      <div className="flex min-w-0 flex-col gap-0.5 px-0.5">
        <p className="line-clamp-1 text-sm">{g.prompt}</p>
        <div className="flex min-w-0 items-center justify-between gap-2 text-xs text-muted-foreground">
          {showAuthor && !g.author ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <WandSparklesIcon className="size-3.5 text-primary" />
              <span className="truncate">Studio drop</span>
            </span>
          ) : showAuthor && g.author ? (
            <span className="flex min-w-0 items-center gap-1.5">
              <AddressAvatar address={g.author.address} className="size-3.5" />
              <span className="truncate font-mono">
                {g.author.xHandle
                  ? `@${g.author.xHandle}`
                  : truncateAddress(g.author.address)}
              </span>
            </span>
          ) : showCharacter ? (
            <span className="truncate font-mono">${g.character.symbol}</span>
          ) : (
            <span />
          )}
          <span className="shrink-0 font-mono tabular-nums">
            <TimeAgo at={g.createdAt} suffix />
          </span>
        </div>
      </div>
    </button>
  )
}
