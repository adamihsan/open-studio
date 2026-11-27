// Owner: agent E. Mission detail: brief, rewards, countdown, leaderboard, join / claim, creator moderation.
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { LocalTime } from "@/components/shared/time"
import { useQuery } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ArrowLeftIcon, TrophyIcon } from "lucide-react"
import { Countdown } from "@/components/shared/countdown"
import { EmptyState } from "@/components/shared/empty-state"
import { MediaThumb } from "@/components/shared/media-card"
import { PageContainer } from "@/components/shared/page-container"
import { SectionHeader } from "@/components/shared/section-header"
import { StatTile } from "@/components/shared/stat-tile"
import { TokenAmount } from "@/components/shared/token-amount"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ClaimPanel, JoinPanel } from "@/features/missions/components/join-panel"
import { Leaderboard, MetricsSourceNote } from "@/features/missions/components/leaderboard"
import { PhaseBadge } from "@/features/missions/components/mission-rows"
import { missionQuery } from "@/features/missions/functions"
import { KPI_LABEL, missionPhase, QUOTE_SYMBOL } from "@/features/missions/lib"
import { useSession } from "@/lib/session"
import { useHydrated } from "@/hooks/use-hydrated"
import type { PageSeo } from "@/lib/seo"

export const Route = createFileRoute("/missions/$vault/$missionId")({
  loader: async ({ context, params }) => {
    const data =
      /^0x[0-9a-fA-F]{40}$/.test(params.vault) && /^\d+$/.test(params.missionId)
        ? await context.queryClient.ensureQueryData(missionQuery(params.vault, params.missionId)).catch(() => null)
        : null
    const seo: PageSeo = data
      ? {
          title: data.mission.title,
          description:
            data.mission.description ||
            `A fan mission for ${data.mission.character.name} ($${data.mission.character.symbol}) on Open Studio.`,
          image: data.mission.character.coverUrl,
          imageAlt: data.mission.character.name,
        }
      : { title: "Mission not found", noindex: true }
    return { seo }
  },
  component: MissionPage,
})

function MissionPage() {
  const { vault, missionId } = Route.useParams()
  const valid = /^0x[0-9a-fA-F]{40}$/.test(vault) && /^\d+$/.test(missionId)
  const q = useQuery({ ...missionQuery(vault, missionId), enabled: valid })
  const { user } = useSession()
  const { address } = useWalletAccount()
  const hydrated = useHydrated()

  if (!valid || (q.isSuccess && !q.data)) {
    return (
      <PageContainer size="narrow">
        <EmptyState
          icon={TrophyIcon}
          title="Mission not found"
          description="It may not be indexed yet, or the link is wrong."
          action={
            <Button variant="outline" asChild>
              <Link to="/missions">All missions</Link>
            </Button>
          }
        />
      </PageContainer>
    )
  }
  if (q.isError) {
    return (
      <PageContainer size="narrow">
        <EmptyState
          icon={TrophyIcon}
          title="Could not load the mission"
          description={q.error.message}
          action={<Button onClick={() => q.refetch()}>Retry</Button>}
        />
      </PageContainer>
    )
  }
  if (!q.data) {
    return (
      <PageContainer className="flex flex-col gap-6">
        <Skeleton className="h-16 w-2/3" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-64 w-full" />
      </PageContainer>
    )
  }

  const { mission: m, entries, xMode } = q.data
  const phase = missionPhase(m.status, m.deadline)
  const isCreator = !!user && user.address.toLowerCase() === m.creator.toLowerCase()
  const sym = m.character.symbol

  return (
    <PageContainer className="flex flex-col gap-8">
      <Link
        to="/missions"
        className="inline-flex w-fit items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
      >
        <ArrowLeftIcon className="size-3.5" /> Missions
      </Link>

      <div className="flex flex-col gap-5 sm:flex-row sm:items-start">
        <Link to="/c/$launcher" params={{ launcher: m.character.launcher }} className="shrink-0">
          <MediaThumb
            src={m.character.coverUrl}
            seed={m.character.launcher}
            label={sym.slice(0, 2)}
            className="size-16 rounded-lg sm:size-20"
          />
        </Link>
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
            <Link
              to="/c/$launcher"
              params={{ launcher: m.character.launcher }}
              className="hover:text-foreground"
            >
              {m.character.name}
            </Link>
            {sym ? <span className="font-mono">${sym}</span> : null}
            <span className="font-mono">· mission #{m.missionId}</span>
          </div>
          <h1 className="text-2xl font-medium tracking-tight text-balance sm:text-[1.75rem]">{m.title}</h1>
          <div className="flex flex-wrap items-center gap-2">
            <PhaseBadge phase={phase} />
            <Badge variant="outline">{KPI_LABEL[m.kpi]} on X</Badge>
            {m.hashtags.map((t) => (
              <Badge key={t} variant="muted" className="font-mono">
                {t}
              </Badge>
            ))}
            {isCreator ? <Badge variant="accent">your mission</Badge> : null}
          </div>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-x-6 gap-y-5 rounded-lg border bg-card p-4 sm:grid-cols-4">
        <StatTile label="USD reward" value={<TokenAmount value={m.rewardQuote} symbol={QUOTE_SYMBOL} />} />
        <StatTile label={`${sym || "Token"} reward`} value={<TokenAmount value={m.rewardTokens} />} />
        <StatTile label="Entrants" value={m.entrantCount} />
        <StatTile
          label={phase === "open" ? "Ends in" : "Ended"}
          value={
            phase === "open" ? (
              <Countdown to={m.deadline} />
            ) : (
              <LocalTime at={m.deadline} className="text-base" />
            )
          }
          hint={phase === "open" ? <LocalTime at={m.deadline} /> : undefined}
        />
      </div>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <div className="flex min-w-0 flex-col gap-8">
          {m.description ? (
            <section className="flex flex-col gap-2">
              <SectionHeader as="h3" title="Brief" />
              <p className="text-sm whitespace-pre-line text-muted-foreground">{m.description}</p>
            </section>
          ) : null}
          <section className="flex flex-col gap-3">
            <SectionHeader
              as="h3"
              title="Leaderboard"
              description={`Ranked by ${m.kpi} of each entrant's post.${
                phase === "settled" ? "" : " Default payout: top 3 at 50/30/20."
              }`}
              action={<MetricsSourceNote entries={entries} />}
            />
            <Leaderboard
              vault={m.vault}
              missionId={m.missionId}
              kpi={m.kpi}
              entries={entries}
              symbol={sym}
              settled={phase === "settled"}
              canModerate={isCreator && (phase === "open" || phase === "awaiting")}
              viewer={hydrated ? address : undefined}
            />
          </section>
        </div>
        <aside className="flex flex-col gap-4">
          {phase === "open" ? <JoinPanel mission={m} xMode={xMode} /> : null}
          {phase === "settled" ? <ClaimPanel mission={m} /> : null}
          {phase === "awaiting" ? (
            <div className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
              The deadline has passed. The platform takes a final metrics snapshot and settles the payouts on-chain;
              winners can then claim here.
            </div>
          ) : null}
          {phase === "cancelled" ? (
            <div className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
              This mission was cancelled and its budget returned to the vault.
            </div>
          ) : null}
          {phase === "settled" ? (
            <div className="rounded-lg border bg-card p-4 text-sm text-muted-foreground">
              Settled: <TokenAmount value={m.awardedQuote} symbol={QUOTE_SYMBOL} /> and{" "}
              <TokenAmount value={m.awardedTokens} symbol={sym} /> to {m.winnerCount} winner
              {m.winnerCount === 1 ? "" : "s"}.
            </div>
          ) : null}
        </aside>
      </div>
    </PageContainer>
  )
}
