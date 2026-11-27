// Owner: agent S. "Gallery" tab on the character page (/c/$launcher?tab=gallery): the latest
// studio drops (post on X / submit to a mission), then community generations for this
// character + "Create with this character" -> /studio?character=.
import { useState } from "react"
import { useInfiniteQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { ImagesIcon, SparklesIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EmptyState } from "@/components/shared/empty-state"
import { SectionHeader } from "@/components/shared/section-header"
import { DropsFeed } from "./drop-card"
import { listCharacterGalleryFn } from "../functions"
import type { GenerationDto } from "../types"
import { GenerationDialog } from "./generation-dialog"
import { GenerationTile } from "./generation-tile"

type KindFilter = "all" | "image" | "video"

export function CharacterGalleryTab({ launcher }: { launcher: string }) {
  const [kind, setKind] = useState<KindFilter>("all")
  const [open, setOpen] = useState<GenerationDto | null>(null)
  const valid = /^0x[0-9a-fA-F]{40}$/.test(launcher)
  const q = useInfiniteQuery({
    queryKey: [
      "studio",
      "gallery",
      launcher.toLowerCase(),
      kind,
      "user",
      "infinite",
    ],
    enabled: valid,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) =>
      listCharacterGalleryFn({
        data: {
          launcher,
          kind: kind === "all" ? undefined : kind,
          source: "user",
          before: pageParam,
        },
      }),
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    staleTime: 10_000,
  })
  const items = q.data?.pages.flatMap((p) => p.items) ?? []

  const createButton = (
    <Button asChild>
      <Link to="/studio" search={{ character: launcher }}>
        <SparklesIcon data-icon="inline-start" />
        Create with this character
      </Link>
    </Button>
  )

  return (
    <div className="flex flex-col gap-8">
      {valid ? <DropsFeed launcher={launcher} limit={8} /> : null}
      <div className="flex flex-col gap-4">
        <SectionHeader
          title="Community creations"
          description="Made by the creator, backers and holders in the studio, from their daily allowance."
        />
        <div className="flex flex-wrap items-center justify-between gap-3">
          <ToggleGroup
            type="single"
            size="sm"
            variant="outline"
            value={kind}
            onValueChange={(v) => v && setKind(v as KindFilter)}
            aria-label="Filter by type"
          >
            <ToggleGroupItem value="all">All</ToggleGroupItem>
            <ToggleGroupItem value="image">Images</ToggleGroupItem>
            <ToggleGroupItem value="video">Videos</ToggleGroupItem>
          </ToggleGroup>
          {items.length ? createButton : null}
        </div>

        {!valid ? (
          <EmptyState
            icon={ImagesIcon}
            title="No creations yet"
            description="Gallery is available for launched characters."
          />
        ) : q.isPending ? (
          <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-4">
            {Array.from({ length: 8 }).map((_, i) => (
              <div key={i} className="flex flex-col gap-2 p-1.5">
                <Skeleton className="aspect-square w-full rounded-md" />
                <Skeleton className="h-4 w-3/4" />
              </div>
            ))}
          </div>
        ) : q.isError ? (
          <EmptyState
            icon={ImagesIcon}
            title="Could not load the gallery"
            description={q.error.message}
            action={
              <Button variant="outline" onClick={() => void q.refetch()}>
                Try again
              </Button>
            }
          />
        ) : !items.length ? (
          <EmptyState
            icon={ImagesIcon}
            title={kind === "all" ? "No creations yet" : `No ${kind}s yet`}
            description="Images and videos generated with this character will show up here."
            action={createButton}
          />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-1 sm:grid-cols-3 lg:grid-cols-4">
              {items.map((g) => (
                <GenerationTile
                  key={g.id}
                  g={g}
                  showAuthor
                  onClick={() => setOpen(g)}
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

        <GenerationDialog
          code={open?.shareCode ?? null}
          initial={open ?? undefined}
          onOpenChange={(o) => !o && setOpen(null)}
        />
      </div>
    </div>
  )
}
