// The signed-in user's generations with filters; polls while anything is rendering.
import { useEffect, useRef, useState } from "react"
import { useInfiniteQuery, useQueryClient } from "@tanstack/react-query"
import { HistoryIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EmptyState } from "@/components/shared/empty-state"
import { listMyGenerationsFn } from "../functions"
import type { GenerationDto } from "../types"
import { GenerationTile } from "./generation-tile"

type KindF = "all" | "image" | "video"
type StatusF = "all" | "active" | "succeeded" | "failed"

export function StudioHistory({
  launcher,
  characterName,
  focusId,
  onSelect,
  onItems,
}: {
  launcher: string | null
  characterName?: string
  focusId: string | null
  onSelect: (g: GenerationDto) => void
  /** Latest items (for the viewer to follow live status). */
  onItems?: (items: Array<GenerationDto>) => void
}) {
  const qc = useQueryClient()
  const [kind, setKind] = useState<KindF>("all")
  const [status, setStatus] = useState<StatusF>("all")
  const [onlyThis, setOnlyThis] = useState(false)
  const filter = {
    kind: kind === "all" ? undefined : kind,
    status: status === "all" ? undefined : status,
    launcher: onlyThis && launcher ? launcher : undefined,
  }
  const q = useInfiniteQuery({
    queryKey: ["studio", "mine", "infinite", filter],
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listMyGenerationsFn({ data: { ...filter, before: pageParam } }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 2_000,
    refetchInterval: (query) =>
      query.state.data?.pages.some((p) =>
        p.items.some((g) => g.status === "queued" || g.status === "running")
      )
        ? 2_500
        : false,
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []

  // When something finishes, refresh the studio status (allowance) and notify the viewer.
  const activeIds = useRef<Set<string>>(new Set())
  useEffect(() => {
    onItems?.(items)
    const now = new Set(
      items
        .filter((g) => g.status === "queued" || g.status === "running")
        .map((g) => g.id)
    )
    const finished = [...activeIds.current].some((id) => !now.has(id))
    activeIds.current = now
    if (finished) void qc.invalidateQueries({ queryKey: ["studio", "status"] })
  }, [q.data])

  const running = items.filter(
    (g) => g.status === "queued" || g.status === "running"
  ).length

  return (
    <section className="flex flex-col gap-3">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-2">
          <h2 className="text-base font-medium tracking-tight">History</h2>
          {running ? (
            <span className="font-mono text-xs text-primary">
              {running} running
            </span>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            spacing={0}
            value={kind}
            onValueChange={(v) => v && setKind(v as KindF)}
            aria-label="Type"
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="image">Images</ToggleGroupItem>
            <ToggleGroupItem value="video">Videos</ToggleGroupItem>
          </ToggleGroup>
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            spacing={0}
            value={status}
            onValueChange={(v) => v && setStatus(v as StatusF)}
            aria-label="Status"
          >
            <ToggleGroupItem value="all">Any</ToggleGroupItem>
            <ToggleGroupItem value="active">Running</ToggleGroupItem>
            <ToggleGroupItem value="succeeded">Done</ToggleGroupItem>
            <ToggleGroupItem value="failed">Failed</ToggleGroupItem>
          </ToggleGroup>
          {launcher ? (
            <label className="flex items-center gap-2 text-xs text-muted-foreground">
              <Switch
                size="sm"
                checked={onlyThis}
                onCheckedChange={setOnlyThis}
              />
              <span className="max-w-32 truncate">
                Only {characterName ?? "this character"}
              </span>
            </label>
          ) : null}
        </div>
      </div>

      {q.isPending ? (
        <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-4">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="flex flex-col gap-2 p-1.5">
              <Skeleton className="aspect-square w-full rounded-md" />
              <Skeleton className="h-4 w-3/4" />
            </div>
          ))}
        </div>
      ) : q.isError ? (
        <EmptyState
          icon={HistoryIcon}
          title="Could not load your history"
          description={q.error.message}
          action={
            <Button variant="outline" onClick={() => void q.refetch()}>
              Try again
            </Button>
          }
        />
      ) : !items.length ? (
        <EmptyState
          icon={HistoryIcon}
          title={
            kind === "all" && status === "all" && !onlyThis
              ? "Nothing generated yet"
              : "Nothing matches these filters"
          }
          description="Your images and videos will collect here."
        />
      ) : (
        <>
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 xl:grid-cols-4">
            {items.map((g) => (
              <GenerationTile
                key={g.id}
                g={g}
                selected={g.id === focusId}
                onClick={() => onSelect(g)}
              />
            ))}
          </div>
          {q.hasNextPage ? (
            <Button
              variant="outline"
              className="self-center"
              disabled={q.isFetchingNextPage}
              onClick={() => void q.fetchNextPage()}
            >
              {q.isFetchingNextPage ? "Loading…" : "Load more"}
            </Button>
          ) : null}
        </>
      )}
    </section>
  )
}
