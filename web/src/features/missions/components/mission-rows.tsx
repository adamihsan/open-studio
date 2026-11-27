// Owner: agent E. Directory rows for missions.
import { LocalTime } from "@/components/shared/time"
import { Badge } from "@/components/ui/badge"
import { Countdown } from "@/components/shared/countdown"
import { ListRow, ListRows } from "@/components/shared/list-row"
import { TokenAmount } from "@/components/shared/token-amount"
import { Skeleton } from "@/components/ui/skeleton"
import { KPI_LABEL, missionPhase, PHASE_LABEL, QUOTE_SYMBOL, type MissionPhase } from "../lib"
import type { MissionSummary } from "../missions.server"

export function PhaseBadge({ phase }: { phase: MissionPhase }) {
  const variant = phase === "open" ? "success" : phase === "awaiting" ? "warning" : phase === "settled" ? "accent" : "muted"
  return <Badge variant={variant}>{PHASE_LABEL[phase]}</Badge>
}

export function TimeLeft({ mission }: { mission: Pick<MissionSummary, "status" | "deadline" | "phase"> }) {
  const phase = missionPhase(mission.status, mission.deadline)
  if (phase === "open") return <Countdown to={mission.deadline} />
  if (phase === "awaiting") return <span className="text-muted-foreground">judging</span>
  return (
    <span className="text-muted-foreground">
      <LocalTime at={mission.deadline} options={{ month: "short", day: "numeric" }} />
    </span>
  )
}

export function MissionRows({
  missions,
  showCharacter = true,
  trailing,
}: {
  missions: ReadonlyArray<MissionSummary>
  showCharacter?: boolean
  trailing?: (m: MissionSummary) => React.ReactNode
}) {
  return (
    <ListRows>
      {missions.map((m) => (
        <ListRow
          key={`${m.vault}-${m.missionId}`}
          link={{ to: "/missions/$vault/$missionId", params: { vault: m.vault, missionId: m.missionId } }}
          thumb={
            showCharacter
              ? { src: m.character.coverUrl, seed: m.character.launcher, label: m.character.symbol.slice(0, 2) }
              : undefined
          }
          title={m.title}
          badge={
            <span className="hidden sm:inline-flex">
              <PhaseBadge phase={missionPhase(m.status, m.deadline)} />
            </span>
          }
          description={
            <>
              {showCharacter ? (
                <span className="font-mono">
                  {m.character.symbol ? `$${m.character.symbol}` : m.character.name}
                  {" · "}
                </span>
              ) : null}
              {KPI_LABEL[m.kpi]} on X
            </>
          }
          metrics={[
            {
              label: QUOTE_SYMBOL,
              value: <TokenAmount value={m.rewardQuote} />,
            },
            {
              label: m.character.symbol || "tokens",
              value: <TokenAmount value={m.rewardTokens} />,
              hideOnMobile: true,
            },
            { label: "entrants", value: m.entrantCount, hideOnMobile: true },
            {
              label: missionPhase(m.status, m.deadline) === "open" ? "time left" : "ended",
              value: <TimeLeft mission={m} />,
              tone: "muted",
            },
          ]}
          trailing={trailing?.(m)}
        />
      ))}
    </ListRows>
  )
}

export function MissionRowsSkeleton({ rows = 4 }: { rows?: number }) {
  return (
    <ListRows>
      {Array.from({ length: rows }).map((_, i) => (
        <div key={i} className="flex items-center gap-4 px-4 py-3">
          <Skeleton className="size-10 rounded-md" />
          <div className="flex flex-1 flex-col gap-1.5">
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-3 w-32" />
          </div>
          <Skeleton className="h-8 w-20" />
        </div>
      ))}
    </ListRows>
  )
}
