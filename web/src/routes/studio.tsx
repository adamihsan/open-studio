// Owner: agent S. Generation studio. ?character=<launcher> preselects a character;
// ?g=<shareCode> opens the public share view of a generation.
import { useEffect, useState } from "react"
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowUpRightIcon, SparklesIcon } from "lucide-react"
import { z } from "zod"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { EmptyState } from "@/components/shared/empty-state"
import { PageContainer } from "@/components/shared/page-container"
import { SectionHeader } from "@/components/shared/section-header"
import { useSession } from "@/lib/session"
import {
  generationQuery,
  studioCharacterQuery,
} from "@/features/studio/functions"
import type { GenerationDto, StudioCharacter } from "@/features/studio/types"
import { StudioComposer } from "@/features/studio/components/studio-composer"
import { StudioHistory } from "@/features/studio/components/studio-history"
import { GenerationMedia } from "@/features/studio/components/generation-media"
import { GenerationActions } from "@/features/studio/components/generation-actions"
import { GenerationDialog } from "@/features/studio/components/generation-dialog"
import { TimeAgo } from "@/components/shared/time"
import { usdLabel } from "@/features/studio/components/format"
import { DropsFeed } from "@/features/studio/components/drop-card"

export const Route = createFileRoute("/studio")({
  staticData: {
    seo: {
      title: "AI studio",
      description:
        "Generate images and videos of launched characters with AI. Each character's studio allowance is funded by its raise and trading.",
    },
  },
  validateSearch: z.object({
    character: z.string().optional(),
    g: z.string().optional(),
  }),
  component: StudioPage,
})

function StudioPage() {
  const { character: characterParam, g: shareCode } = Route.useSearch()
  const navigate = Route.useNavigate()
  const qc = useQueryClient()
  const { user } = useSession()

  const [picked, setPicked] = useState<StudioCharacter | null>(null)
  const preselect = useQuery({
    ...studioCharacterQuery(characterParam),
    enabled:
      !!characterParam && picked?.launcher !== characterParam?.toLowerCase(),
  })
  const character = picked ?? (characterParam ? (preselect.data ?? null) : null)

  const [focus, setFocus] = useState<GenerationDto | null>(null)

  return (
    <PageContainer size="wide" className="flex flex-col gap-6">
      <SectionHeader
        as="h1"
        eyebrow="Studio"
        title="Create with a character"
        description="Pick a character and its reference images, describe a scene, and get an on-model image or a 5 second video."
        action={
          character ? (
            <Button variant="ghost" size="sm" asChild>
              <Link
                to="/c/$launcher"
                params={{ launcher: character.launcher }}
                search={{ tab: "gallery" }}
              >
                {character.name} gallery
                <ArrowUpRightIcon data-icon="inline-end" />
              </Link>
            </Button>
          ) : undefined
        }
      />

      <div className="grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[360px_minmax(0,1fr)] lg:items-start xl:grid-cols-[380px_minmax(0,1fr)]">
        <div className="lg:sticky lg:top-20">
          <StudioComposer
            character={character}
            characterLoading={
              !!characterParam && !picked && preselect.isPending
            }
            onCharacterChange={(c) => {
              setPicked(c)
              void navigate({
                search: (s) => ({ ...s, character: c.launcher }),
                replace: true,
              })
            }}
            onCreated={(g) => {
              setFocus(g)
              qc.setQueryData(generationQuery(g.shareCode).queryKey, g)
            }}
          />
        </div>

        <div className="flex min-w-0 flex-col gap-8">
          <Viewer focus={focus} character={character} />
          <DropsFeed
            key={character?.launcher ?? "all"}
            launcher={character?.launcher}
            limit={6}
            compact
            title={character ? `${character.name} drops` : "Latest drops"}
          />
          {user ? (
            <StudioHistory
              launcher={character?.launcher ?? null}
              characterName={character?.name}
              focusId={focus?.id ?? null}
              onSelect={setFocus}
              onItems={(items) => {
                if (!focus) return
                const fresh = items.find((i) => i.id === focus.id)
                if (
                  fresh &&
                  (fresh.status !== focus.status || fresh.stage !== focus.stage)
                )
                  setFocus(fresh)
              }}
            />
          ) : null}
        </div>
      </div>

      <GenerationDialog
        code={shareCode ?? null}
        onOpenChange={(open) => {
          if (!open)
            void navigate({
              search: (s) => ({ ...s, g: undefined }),
              replace: true,
            })
        }}
      />
    </PageContainer>
  )
}

function Viewer({
  focus,
  character,
}: {
  focus: GenerationDto | null
  character: StudioCharacter | null
}) {
  const qc = useQueryClient()
  // Follow the focused generation live (polls while queued/running).
  const live = useQuery({
    ...generationQuery(focus?.shareCode ?? ""),
    enabled: !!focus,
    initialData: focus ?? undefined,
  })
  const g = live.data ?? focus
  const status = g?.status
  useEffect(() => {
    if (status === "failed" || status === "succeeded") {
      void qc.invalidateQueries({ queryKey: ["studio", "status"] })
      void qc.invalidateQueries({ queryKey: ["studio", "mine"] })
    }
  }, [status, qc])

  if (!g) {
    return (
      <div className="flex min-h-80 flex-col items-center justify-center gap-4 rounded-xl border border-dashed bg-card/40 p-8 text-center">
        {character?.coverUrl ? (
          <img
            src={character.coverUrl}
            alt=""
            className="ring-hairline size-20 rounded-lg object-cover"
          />
        ) : null}
        <EmptyState
          className="border-0 bg-transparent p-0"
          icon={character?.coverUrl ? undefined : SparklesIcon}
          title={
            character
              ? `Ready to create with ${character.name}`
              : "Your creation appears here"
          }
          description={
            character
              ? "Write a prompt and hit Generate. Images take a few seconds, videos one to three minutes."
              : "Choose a character on the left to get started."
          }
        />
      </div>
    )
  }

  return (
    <section className="flex flex-col gap-3">
      <div className="flex items-center justify-center rounded-xl border bg-card p-2 sm:p-3">
        <GenerationMedia g={g} maxHeight="68dvh" rounded="rounded-md" />
      </div>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="flex min-w-0 flex-col gap-1">
          <p className="line-clamp-2 text-sm">{g.prompt}</p>
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
            <Badge variant="muted" className="font-mono">
              {g.kind}
            </Badge>
            <span className="font-mono">${g.character.symbol}</span>
            <span>·</span>
            <span className="font-mono">{g.aspectRatio}</span>
            <span>·</span>
            <span className="font-mono">{usdLabel(g.cost)}</span>
            {g.model ? (
              <>
                <span>·</span>
                <span className="truncate font-mono">{g.model}</span>
              </>
            ) : null}
            <span>·</span>
            <span>
              <TimeAgo at={g.createdAt} suffix />
            </span>
            {g.provider === "mock" ? (
              <Badge variant="warning">mock</Badge>
            ) : null}
          </div>
        </div>
        <GenerationActions g={g} />
      </div>
    </section>
  )
}
