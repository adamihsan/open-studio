// Owner: agent C. Character page. Tabs: overview/trade (C), gallery (D's component),
// missions (E's component). Tab state lives in the `tab` search param.
import { createFileRoute, Link, notFound } from "@tanstack/react-router"
import { useQuery } from "@tanstack/react-query"
import { CompassIcon } from "lucide-react"
import { z } from "zod"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { AddressDisplay } from "@/components/shared/address"
import { EmptyState } from "@/components/shared/empty-state"
import { MediaThumb } from "@/components/shared/media-card"
import { PageContainer } from "@/components/shared/page-container"
import { CharacterGalleryTab } from "@/features/studio/components/character-gallery-tab"
import { CharacterMissionsTab } from "@/features/missions/components/character-missions-tab"
import {
  characterActivityQuery,
  characterQuery,
} from "@/features/characters/functions"
import {
  CharacterOverview,
  HeaderFigures,
  useCharacterState,
} from "@/features/characters/components/character-view"
import { StatusBadge } from "@/features/characters/components/common"
import type { CharacterDetail } from "@/features/characters/types"
import type { PageSeo } from "@/lib/seo"

const TABS = ["overview", "gallery", "missions"] as const
const TAB_LABELS: Record<(typeof TABS)[number], string> = {
  overview: "Overview & trade",
  gallery: "Gallery",
  missions: "Missions",
}

export const Route = createFileRoute("/c/$launcher")({
  validateSearch: z.object({ tab: z.enum(TABS).optional() }),
  loader: async ({ context, params }) => {
    if (!/^0x[0-9a-fA-F]{40}$/.test(params.launcher)) throw notFound()
    const [c] = await Promise.all([
      context.queryClient.ensureQueryData(characterQuery(params.launcher)),
      context.queryClient
        .ensureQueryData(characterActivityQuery(params.launcher, 60))
        .catch(() => null),
    ])
    if (!c) throw notFound()
    const seo: PageSeo = {
      title: `${c.name} ($${c.symbol})`,
      description: c.description,
      image: c.coverUrl ?? c.variants[0]?.url ?? null,
      imageAlt: c.name,
    }
    return { seo }
  },
  component: CharacterPage,
  pendingComponent: CharacterSkeleton,
  notFoundComponent: () => (
    <PageContainer size="narrow">
      <EmptyState
        icon={CompassIcon}
        title="Character not found"
        description="No launcher from this factory exists at that address."
        action={
          <Button asChild>
            <Link to="/">Back to Explore</Link>
          </Button>
        }
      />
    </PageContainer>
  ),
})

function CharacterPage() {
  const { launcher } = Route.useParams()
  const { data } = useQuery(characterQuery(launcher))
  if (!data) return <CharacterSkeleton />
  return <CharacterBody character={data} />
}

function CharacterBody({ character }: { character: CharacterDetail }) {
  const { tab = "overview" } = Route.useSearch()
  const state = useCharacterState(character)
  const cover = character.coverUrl ?? character.variants[0]?.url

  return (
    <PageContainer className="flex flex-col gap-8">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <MediaThumb
          src={cover}
          seed={character.launcher}
          label={character.symbol.slice(0, 2)}
          className="size-20 shrink-0 rounded-lg sm:size-24"
        />
        <div className="flex min-w-0 flex-1 flex-col gap-1.5">
          <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
            <h1 className="truncate text-2xl font-medium tracking-tight">
              {character.name}
            </h1>
            <span className="font-mono text-sm text-muted-foreground">
              ${character.symbol}
            </span>
            <StatusBadge status={state.status} />
          </div>
          <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <span>by</span>
            <AddressDisplay address={character.creator} className="text-xs" />
          </div>
        </div>
        <HeaderFigures state={state} />
      </div>
      <Tabs value={tab}>
        <TabsList variant="line">
          {TABS.map((t) => (
            <TabsTrigger key={t} value={t} asChild>
              <Link to="." search={{ tab: t }} replace resetScroll={false}>
                {TAB_LABELS[t]}
              </Link>
            </TabsTrigger>
          ))}
        </TabsList>
        <TabsContent value="overview" className="pt-6">
          <CharacterOverview character={character} state={state} />
        </TabsContent>
        <TabsContent value="gallery" className="pt-6">
          <CharacterGalleryTab launcher={character.launcher} />
        </TabsContent>
        <TabsContent value="missions" className="pt-6">
          <CharacterMissionsTab launcher={character.launcher} />
        </TabsContent>
      </Tabs>
    </PageContainer>
  )
}

function CharacterSkeleton() {
  return (
    <PageContainer className="flex flex-col gap-8">
      <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
        <Skeleton className="size-20 rounded-lg sm:size-24" />
        <div className="flex flex-1 flex-col gap-2">
          <Skeleton className="h-7 w-56" />
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
      </div>
      <Skeleton className="h-8 w-72" />
      <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Skeleton className="h-96 w-full" />
        <Skeleton className="h-80 w-full" />
      </div>
    </PageContainer>
  )
}
