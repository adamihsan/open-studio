// Owner: agent C. Explore: hero + character directory from the DB (indexer + launch writes).
// `?q=` comes from the header search and the hero search box; `?filter=` funding | live.
import { createFileRoute, Link } from "@tanstack/react-router"
import { keepPreviousData, useQuery } from "@tanstack/react-query"
import {
  ArrowRightIcon,
  RocketIcon,
  SearchXIcon,
  TriangleAlertIcon,
} from "lucide-react"
import { z } from "zod"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EmptyState } from "@/components/shared/empty-state"
import { PageContainer } from "@/components/shared/page-container"
import { SectionHeader } from "@/components/shared/section-header"
import {
  CharacterDirectory,
  HomeHero,
  HowItWorks,
  LaunchCallout,
} from "@/features/characters/components/home-hero"
import {
  charactersListQuery,
  directoryFilter,
} from "@/features/characters/functions"
import { recentGenerationsQuery } from "@/features/studio/functions"
import { RecentGenerationsStrip } from "@/features/studio/components/recent-generations-strip"
import { homeStructuredData } from "@/lib/seo"

export const Route = createFileRoute("/")({
  validateSearch: z.object({
    q: z.string().optional(),
    filter: directoryFilter.optional(),
  }),
  staticData: { seo: { structuredData: homeStructuredData } },
  loaderDeps: ({ search }) => ({ q: search.q, filter: search.filter }),
  loader: async ({ context, deps }) => {
    await Promise.all([
      context.queryClient.ensureQueryData(
        charactersListQuery(deps.q, deps.filter)
      ),
      deps.q
        ? null
        : context.queryClient
            .ensureQueryData(recentGenerationsQuery)
            .catch(() => null),
    ])
  },
  component: ExplorePage,
})

const FILTER_LABELS = { all: "All", funding: "Funding", live: "Live" } as const

function ExplorePage() {
  const { q, filter = "all" } = Route.useSearch()
  const navigate = Route.useNavigate()
  const list = useQuery({
    ...charactersListQuery(q, filter),
    placeholderData: keepPreviousData,
  })
  const items = list.data?.items ?? []
  const filtered = !!q || filter !== "all"

  return (
    <PageContainer className="flex flex-col gap-12">
      <HomeHero
        key={q ?? ""}
        initialQuery={q ?? ""}
        stats={list.data?.stats}
        loading={list.isLoading}
      />

      <section className="flex flex-col gap-4">
        <SectionHeader
          title={q ? `Results for “${q}”` : "Characters"}
          description={
            q
              ? undefined
              : "Back a character while it funds, or trade it once it is live."
          }
          action={
            <>
              <ToggleGroup
                type="single"
                size="sm"
                variant="outline"
                value={filter}
                onValueChange={(v) =>
                  v &&
                  void navigate({
                    search: (prev) => ({
                      ...prev,
                      filter:
                        v === "all" ? undefined : (v as "funding" | "live"),
                    }),
                    replace: true,
                    resetScroll: false,
                  })
                }
              >
                {(["all", "funding", "live"] as const).map((f) => (
                  <ToggleGroupItem key={f} value={f} className="px-3 text-xs">
                    {FILTER_LABELS[f]}
                  </ToggleGroupItem>
                ))}
              </ToggleGroup>
              <Button
                variant="ghost"
                size="sm"
                asChild
                className="hidden sm:inline-flex"
              >
                <Link to="/launch">
                  Launch yours
                  <ArrowRightIcon data-icon="inline-end" />
                </Link>
              </Button>
            </>
          }
        />
        {list.isLoading ? (
          <div className="flex flex-col divide-y rounded-lg border bg-card">
            {Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="flex items-center gap-4 px-4 py-3">
                <Skeleton className="size-11 rounded-md" />
                <div className="flex flex-1 flex-col gap-1.5">
                  <Skeleton className="h-4 w-48" />
                  <Skeleton className="h-3 w-72 max-w-full" />
                </div>
                <Skeleton className="h-8 w-20" />
              </div>
            ))}
          </div>
        ) : list.isError ? (
          <EmptyState
            icon={TriangleAlertIcon}
            title="Could not load characters"
            description={list.error.message}
            action={
              <Button variant="outline" onClick={() => void list.refetch()}>
                Retry
              </Button>
            }
          />
        ) : items.length ? (
          <CharacterDirectory items={items} />
        ) : filtered ? (
          <EmptyState
            icon={SearchXIcon}
            title="No matches"
            description={
              q
                ? "No character name, ticker, description or creator matches that search."
                : filter === "live"
                  ? "No character has reached its target yet."
                  : "No character is funding right now."
            }
            action={
              <Button variant="outline" asChild>
                <Link to="/">Clear filters</Link>
              </Button>
            }
          />
        ) : (
          <EmptyState
            icon={RocketIcon}
            title="No characters yet"
            description="Be the first: upload a few variants, set a target and let fans fund the launch."
            action={
              <Button asChild>
                <Link to="/launch">Launch a character</Link>
              </Button>
            }
          />
        )}
      </section>

      {!q ? (
        <>
          <RecentGenerationsStrip />
          <section className="flex flex-col gap-4">
            <SectionHeader title="How it works" />
            <HowItWorks />
          </section>
          <LaunchCallout />
        </>
      ) : null}
    </PageContainer>
  )
}
