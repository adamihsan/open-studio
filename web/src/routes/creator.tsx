// Owner: agent E. Creator dashboard: my characters, earnings (raise share + tax, claimCreator()), vault budget,
// missions (create / cancel), studio budget (S's CreatorStudioCard).
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { ChevronDownIcon, ExternalLinkIcon, LayoutDashboardIcon, PlusIcon, RocketIcon } from "lucide-react"
import { useState } from "react"
import type { Address } from "viem"
import { missionVaultAbi } from "@/contracts"
import { truncateAddress } from "@/components/shared/address"
import { EmptyState } from "@/components/shared/empty-state"
import { ListRow, ListRows } from "@/components/shared/list-row"
import { MediaThumb } from "@/components/shared/media-card"
import { PageContainer } from "@/components/shared/page-container"
import { SectionHeader } from "@/components/shared/section-header"
import { TxButton } from "@/components/shared/tx-button"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { SignInGate } from "@/components/wallet/sign-in-gate"
import { CreateMissionForm } from "@/features/missions/components/create-mission-form"
import { CreatorEarningsPanel } from "@/features/missions/components/creator-earnings"
import { MissionRows } from "@/features/missions/components/mission-rows"
import { useVaultBudget, VaultBudgetPanel } from "@/features/missions/components/vault-budget"
import { creatorDashboardQuery } from "@/features/missions/functions"
import type { MissionSummary } from "@/features/missions/missions.server"
import { CreatorStudioCard } from "@/features/studio/creator-studio-card"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/creator")({
  staticData: { seo: { title: "Creator dashboard", noindex: true } },
  component: CreatorPage,
})

function CreatorPage() {
  return (
    <PageContainer className="flex flex-col gap-8">
      <SectionHeader
        as="h1"
        eyebrow="Creator"
        title="Creator dashboard"
        description="Your characters, their Mission Vaults, missions and earnings."
      />
      <SignInGate description="Sign in with the wallet that launched your characters.">
        <Dashboard />
      </SignInGate>
    </PageContainer>
  )
}

function Dashboard() {
  const q = useQuery(creatorDashboardQuery)
  if (q.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-40 w-full rounded-lg" />
        <Skeleton className="h-40 w-full rounded-lg" />
      </div>
    )
  }
  if (q.isError) {
    return (
      <EmptyState
        icon={LayoutDashboardIcon}
        title="Could not load your dashboard"
        description={q.error.message}
        action={<Button onClick={() => q.refetch()}>Retry</Button>}
      />
    )
  }
  const { launched, funding } = q.data
  if (!launched.length && !funding.length) {
    return (
      <EmptyState
        icon={RocketIcon}
        title="No characters yet"
        description="Launch a character: you receive 25% of the raise at launch and a share of every trade, and its Mission Vault funds missions and AI content."
        action={
          <Button asChild>
            <Link to="/launch">Launch a character</Link>
          </Button>
        }
      />
    )
  }
  return (
    <div className="flex flex-col gap-10">
      {launched.map((c) => (
        <LaunchedCharacter key={c.vault} c={c} />
      ))}
      {funding.length ? (
        <section className="flex flex-col gap-3">
          <SectionHeader as="h3" title="Funding" description="Missions open once these characters launch." />
          <ListRows>
            {funding.map((f) => (
              <ListRow
                key={f.launcher}
                link={{ to: "/c/$launcher", params: { launcher: f.launcher } }}
                thumb={{ src: f.coverUrl, seed: f.launcher, label: f.symbol.slice(0, 2) }}
                title={f.name}
                mono={`$${f.symbol}`}
                badge={<Badge variant="muted">{f.status}</Badge>}
              />
            ))}
          </ListRows>
        </section>
      ) : null}
    </div>
  )
}

type Launched = {
  vault: string
  token: string
  launcher: string
  taxProcessor: string | null
  name: string
  symbol: string
  coverUrl: string | null
  raiseCreator: string | null
  missions: Array<MissionSummary>
}

function LaunchedCharacter({ c }: { c: Launched }) {
  const budget = useVaultBudget(c.vault as Address, c.taxProcessor as Address | null)
  const [open, setOpen] = useState(false)
  return (
    <section id={c.vault} className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center gap-3">
        <MediaThumb src={c.coverUrl} seed={c.launcher} label={c.symbol.slice(0, 2)} className="size-11 rounded-md" />
        <div className="flex min-w-0 flex-1 flex-col">
          <div className="flex items-center gap-2">
            <h2 className="truncate text-lg font-medium tracking-tight">{c.name}</h2>
            {c.symbol ? <span className="font-mono text-sm text-muted-foreground">${c.symbol}</span> : null}
            <Badge variant="success">live</Badge>
          </div>
          <span className="truncate font-mono text-xs text-muted-foreground">
            vault <span className="hidden sm:inline">{c.vault}</span>
            <span className="sm:hidden">{truncateAddress(c.vault)}</span>
          </span>
        </div>
        <Button variant="ghost" size="sm" asChild>
          <Link to="/c/$launcher" params={{ launcher: c.launcher }} search={{ tab: "missions" }}>
            Character page
            <ExternalLinkIcon data-icon="inline-end" />
          </Link>
        </Button>
      </div>

      <CreatorEarningsPanel vault={c.vault as Address} raiseCreator={c.raiseCreator} budget={budget} />

      <VaultBudgetPanel vault={c.vault as Address} taxProcessor={c.taxProcessor as Address | null} symbol={c.symbol} budget={budget} />

      <CreatorStudioCard launcher={c.launcher as Address} />

      <div className="rounded-lg border bg-card">
        <button
          type="button"
          onClick={() => setOpen((o) => !o)}
          className="flex w-full items-center justify-between gap-2 px-4 py-3 text-left hover:bg-muted/60"
          aria-expanded={open}
        >
          <span className="flex items-center gap-2 text-sm font-medium">
            <PlusIcon className="size-4" /> New mission
          </span>
          <ChevronDownIcon className={cn("size-4 text-muted-foreground transition-transform", open && "rotate-180")} />
        </button>
        {open ? (
          <div className="border-t p-4">
            <CreateMissionForm vault={c.vault as Address} symbol={c.symbol} budget={budget} onCreated={() => setOpen(false)} />
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-3">
        <SectionHeader as="h3" title="Missions" />
        {c.missions.length ? (
          <MissionRows missions={c.missions} showCharacter={false} trailing={(m) => <CancelButton m={m} budget={budget} />} />
        ) : (
          <p className="text-sm text-muted-foreground">No missions yet. Open one to reward the people who spread {c.name}.</p>
        )}
      </div>
    </section>
  )
}

const GRACE_MS = 14 * 86_400_000

function CancelButton({ m, budget }: { m: MissionSummary; budget: ReturnType<typeof useVaultBudget> }) {
  const qc = useQueryClient()
  if (m.status !== "open") return null
  const now = Date.now()
  const deadline = new Date(m.deadline).getTime()
  const allowed = (m.entrantCount === 0 && now >= deadline) || now >= deadline + GRACE_MS
  if (!allowed) return null
  return (
    <div onClick={(e) => e.preventDefault()}>
      <TxButton
        size="sm"
        variant="ghost"
        tx={() => ({
          address: m.vault as Address,
          abi: missionVaultAbi,
          functionName: "cancelMission",
          args: [BigInt(m.missionId)] as const,
        })}
        options={{
          pending: "Cancelling…",
          success: "Mission cancelled; budget returned to the vault",
          errors: { CannotCancel: "This mission can't be cancelled yet" },
          onSuccess: async () => {
            await budget.refetch()
            setTimeout(() => void qc.invalidateQueries({ queryKey: ["missions"] }), 2500)
          },
        }}
      >
        Cancel
      </TxButton>
    </div>
  )
}
