// Owner: agent E. Directory of missions across characters + the viewer's X account.
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router"
import { TrophyIcon } from "lucide-react"
import { useEffect } from "react"
import { toast } from "sonner"
import { z } from "zod"
import { EmptyState } from "@/components/shared/empty-state"
import { PageContainer } from "@/components/shared/page-container"
import { SectionHeader } from "@/components/shared/section-header"
import { StatTile } from "@/components/shared/stat-tile"
import { TokenAmount } from "@/components/shared/token-amount"
import { Button } from "@/components/ui/button"
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs"
import { MissionRows, MissionRowsSkeleton } from "@/features/missions/components/mission-rows"
import { XAccountPanel, XLogo } from "@/features/missions/components/x-account"
import { missionsListQuery } from "@/features/missions/functions"
import { QUOTE_SYMBOL } from "@/features/missions/lib"

const FILTERS = ["open", "awaiting", "settled", "all"] as const
const FILTER_LABEL: Record<(typeof FILTERS)[number], string> = {
  open: "Open",
  awaiting: "Awaiting settlement",
  settled: "Settled",
  all: "All",
}

export const Route = createFileRoute("/missions/")({
  staticData: {
    seo: {
      title: "Fan missions",
      description:
        "Missions ask fans to post about a character on X. The top posts by views, likes or reposts share a reward funded by the raise and trading.",
    },
  },
  validateSearch: z.object({
    status: z.enum(FILTERS).optional(),
    x: z.enum(["linked", "error"]).optional(),
    reason: z.string().max(200).optional(),
  }),
  loaderDeps: ({ search }) => ({ status: search.status ?? "open" }),
  loader: ({ context, deps }) => context.queryClient.ensureQueryData(missionsListQuery(deps.status)),
  component: MissionsPage,
})

function MissionsPage() {
  const { status = "open", x, reason } = Route.useSearch()
  const navigate = useNavigate({ from: "/missions/" })
  const q = useQuery(missionsListQuery(status))

  useEffect(() => {
    if (!x) return
    if (x === "linked") toast.success("X account linked")
    else toast.error(reason ?? "Could not link your X account")
    void navigate({ search: (s) => ({ ...s, x: undefined, reason: undefined }), replace: true })
  }, [x, reason, navigate])

  const counts = q.data?.counts
  return (
    <PageContainer className="flex flex-col gap-10">
      <SectionHeader
        as="h1"
        eyebrow="Missions"
        title="Missions"
        description="Creators fund missions from their character's vault. Post about the character on X, climb the leaderboard, get paid in USD and tokens on-chain."
      />

      <div className="grid grid-cols-3 gap-6 sm:max-w-xl">
        <StatTile label="Open" value={counts?.open ?? "—"} loading={q.isPending} />
        <StatTile label="Awaiting settlement" value={counts?.awaiting ?? "—"} loading={q.isPending} />
        <StatTile
          label="Paid to winners"
          loading={q.isPending}
          value={<TokenAmount value={counts?.paidQuote ?? null} symbol={QUOTE_SYMBOL} />}
        />
      </div>

      <section className="flex flex-col gap-4">
        <Tabs value={status}>
          <TabsList variant="line" className="max-w-full overflow-x-auto">
            {FILTERS.map((f) => (
              <TabsTrigger key={f} value={f} asChild>
                <Link to="." search={{ status: f }} replace resetScroll={false}>
                  {FILTER_LABEL[f]}
                </Link>
              </TabsTrigger>
            ))}
          </TabsList>
        </Tabs>
        {q.isPending ? (
          <MissionRowsSkeleton />
        ) : q.isError ? (
          <EmptyState
            icon={TrophyIcon}
            title="Could not load missions"
            description={q.error.message}
            action={
              <Button variant="outline" onClick={() => q.refetch()}>
                Retry
              </Button>
            }
          />
        ) : q.data.missions.length === 0 ? (
          <EmptyState
            icon={TrophyIcon}
            title={status === "open" ? "No open missions right now" : "Nothing here yet"}
            description="When a creator opens a mission (e.g. most views on X), it shows up here."
            action={
              <Button variant="outline" asChild>
                <Link to="/creator">Open a mission</Link>
              </Button>
            }
          />
        ) : (
          <MissionRows missions={q.data.missions} />
        )}
      </section>

      <section id="x-account" className="flex flex-col gap-4">
        <SectionHeader
          title={
            <span className="inline-flex items-center gap-2">
              <XLogo className="size-4" />
              Your X account
            </span>
          }
          description="Entries are verified against the X account linked to your wallet."
        />
        <div className="rounded-lg border bg-card p-4">
          <XAccountPanel returnTo="/missions" />
        </div>
      </section>
    </PageContainer>
  )
}
