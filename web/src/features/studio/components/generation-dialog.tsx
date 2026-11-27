// Public detail / share view of one generation (by share code). Used by /studio?g=<code>
// and the character gallery tab.
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import {
  ArrowUpRightIcon,
  ImageOffIcon,
  SparklesIcon,
  WandSparklesIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog"
import { Skeleton } from "@/components/ui/skeleton"
import { AddressDisplay } from "@/components/shared/address"
import { EmptyState } from "@/components/shared/empty-state"
import { generationQuery } from "../functions"
import type { GenerationDto } from "../types"
import { GenerationActions } from "./generation-actions"
import { DropCaption, MissionLinks } from "./drop-card"
import { GenerationMedia } from "./generation-media"
import { shortDateTime } from "./format"

export function GenerationDialog({
  code,
  initial,
  onOpenChange,
}: {
  code: string | null
  /** Already-loaded data to show instantly (e.g. from a list). */
  initial?: GenerationDto
  onOpenChange: (open: boolean) => void
}) {
  const q = useQuery({
    ...generationQuery(code ?? ""),
    enabled: !!code,
    initialData: initial && initial.shareCode === code ? initial : undefined,
  })
  const g = q.data
  return (
    <Dialog open={!!code} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto p-0 sm:max-w-4xl">
        {q.isPending && !g ? (
          <div className="flex flex-col gap-4 p-4">
            <DialogTitle className="sr-only">Loading</DialogTitle>
            <Skeleton className="aspect-square w-full rounded-lg" />
            <Skeleton className="h-5 w-1/2" />
          </div>
        ) : !g ? (
          <div className="p-4">
            <DialogTitle className="sr-only">Not found</DialogTitle>
            <EmptyState
              icon={ImageOffIcon}
              title="Generation not found"
              description="The link may be wrong, or the generation was removed."
            />
          </div>
        ) : (
          <div className="grid md:grid-cols-[minmax(0,1fr)_300px]">
            <div className="flex items-center justify-center bg-muted/40 p-3 md:p-4">
              <GenerationMedia g={g} maxHeight="70dvh" rounded="rounded-md" />
            </div>
            <div className="flex min-w-0 flex-col gap-4 border-t p-4 md:border-t-0 md:border-l">
              <div className="flex flex-col gap-1 pr-8">
                <div className="flex items-center gap-2">
                  <Badge variant="muted" className="font-mono">
                    {g.kind}
                  </Badge>
                  <span className="font-mono text-xs text-muted-foreground">
                    {g.aspectRatio}
                  </span>
                </div>
                <DialogTitle className="text-base font-medium">
                  <Link
                    to="/c/$launcher"
                    params={{ launcher: g.launcher }}
                    search={{ tab: "gallery" }}
                    className="hover:underline"
                  >
                    {g.character.name}
                  </Link>{" "}
                  <span className="font-mono text-sm text-muted-foreground">
                    ${g.character.symbol}
                  </span>
                </DialogTitle>
              </div>
              <DialogDescription className="text-sm whitespace-pre-wrap text-foreground">
                {g.prompt}
              </DialogDescription>
              {g.caption ? <DropCaption caption={g.caption} /> : null}
              <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-xs">
                <dt className="text-muted-foreground">By</dt>
                <dd className="min-w-0">
                  {g.author ? (
                    <AddressDisplay
                      address={g.author.address}
                      label={
                        g.author.xHandle ? `@${g.author.xHandle}` : undefined
                      }
                      explorer={false}
                    />
                  ) : (
                    <span className="flex items-center gap-1.5">
                      <WandSparklesIcon className="size-3.5 text-primary" />
                      Studio drop
                    </span>
                  )}
                </dd>
                <dt className="text-muted-foreground">Created</dt>
                <dd className="font-mono">{shortDateTime(g.createdAt)}</dd>
                {g.model ? (
                  <>
                    <dt className="text-muted-foreground">Model</dt>
                    <dd className="truncate font-mono">{g.model}</dd>
                  </>
                ) : null}
                <dt className="text-muted-foreground">Code</dt>
                <dd className="font-mono">{g.shareCode}</dd>
              </dl>
              {g.references.length ? (
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">
                    References
                  </span>
                  <div className="flex gap-1.5">
                    {g.references.map((r) => (
                      <img
                        key={r.variantId}
                        src={r.mediaUrl}
                        alt={r.label}
                        title={r.label}
                        className="ring-hairline size-12 rounded-md object-cover"
                      />
                    ))}
                  </div>
                </div>
              ) : null}
              <div className="mt-auto flex flex-col gap-2 pt-2">
                <GenerationActions g={g} />
                {g.source === "drop" && g.status === "succeeded" ? (
                  <MissionLinks launcher={g.launcher} />
                ) : null}
                <Button
                  variant="ghost"
                  size="sm"
                  className="justify-start"
                  asChild
                >
                  <Link to="/studio" search={{ character: g.launcher }}>
                    <SparklesIcon data-icon="inline-start" />
                    Create with {g.character.name}
                    <ArrowUpRightIcon data-icon="inline-end" />
                  </Link>
                </Button>
              </div>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  )
}
