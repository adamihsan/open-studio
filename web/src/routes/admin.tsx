// Owner: agent E. Admin (ADMIN_ADDRESSES only): mission judging (metrics, disqualification overrides,
// payout proposal), settlement from the platform attester wallet, and the protocol share per vault.
import { LocalTime } from "@/components/shared/time"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { createFileRoute, Link } from "@tanstack/react-router"
import { CameraIcon, CheckCircle2Icon, GavelIcon, PencilIcon, ShieldCheckIcon, ShieldIcon } from "lucide-react"
import { useEffect, useMemo, useState } from "react"
import { toast } from "sonner"
import { formatUnits } from "viem"
import { EmptyState } from "@/components/shared/empty-state"
import { PageContainer } from "@/components/shared/page-container"
import { SectionHeader } from "@/components/shared/section-header"
import { TokenAmount } from "@/components/shared/token-amount"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { SignInGate } from "@/components/wallet/sign-in-gate"
import { truncateAddress } from "@/components/shared/address"
import { MissionRows } from "@/features/missions/components/mission-rows"
import { ProtocolPanel } from "@/features/missions/components/protocol-panel"
import {
  adminOverrideDqFn,
  adminQueueQuery,
  adminSnapshotFn,
  setManualMetricsFn,
  settleMissionFn,
} from "@/features/missions/functions"
import { compactNumber, KPI_LABEL, KPI_UNIT, QUOTE_SYMBOL } from "@/features/missions/lib"
import type { LeaderboardEntry, MissionSummary } from "@/features/missions/missions.server"
import { formatAmount, parseAmount } from "@/lib/amount"
import { cn } from "@/lib/utils"

export const Route = createFileRoute("/admin")({
  staticData: { seo: { title: "Admin", noindex: true } },
  component: AdminPage,
})

function AdminPage() {
  return (
    <PageContainer className="flex flex-col gap-8">
      <SectionHeader
        as="h1"
        eyebrow="Admin"
        title="Missions and protocol"
        description="Missions past their deadline: snapshot X metrics (or enter them manually), review the ranking and payouts, then settle on-chain from the platform attester. Below: the protocol's share in each vault."
      />
      <SignInGate description="Sign in with an admin wallet (ADMIN_ADDRESSES).">
        <AdminQueue />
      </SignInGate>
    </PageContainer>
  )
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Failed")
const SOURCE: Record<string, string> = { x_api: "X API", dev_stub: "dev stub", none: "not configured" }

type SettleResult = Awaited<ReturnType<typeof settleMissionFn>>
type SettledItem = { mission: MissionSummary; result: SettleResult }

function AdminQueue() {
  const q = useQuery(adminQueueQuery)
  const [settled, setSettled] = useState<Array<SettledItem>>([])
  if (q.isPending) return <Skeleton className="h-64 w-full rounded-lg" />
  if (q.isError) {
    const forbidden = /admins only/i.test(q.error.message)
    return (
      <EmptyState
        icon={ShieldIcon}
        title={forbidden ? "Admins only" : "Could not load"}
        description={forbidden ? "Your address is not in ADMIN_ADDRESSES." : q.error.message}
      />
    )
  }
  const { awaiting, open, xMode } = q.data
  return (
    <div className="flex flex-col gap-10">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        X metrics source: <Badge variant={xMode === "x_api" ? "success" : xMode === "dev_stub" ? "warning" : "muted"}>{SOURCE[xMode]}</Badge>
        {xMode === "none" ? <span>Enter metrics manually per entrant.</span> : null}
      </div>
      {settled.length ? (
        <section className="flex flex-col gap-3">
          <SectionHeader title="Settled just now" />
          {settled.map(({ mission: sm, result }) => (
            <SettledResult key={result.hash} mission={sm} result={result} />
          ))}
        </section>
      ) : null}
      <section className="flex flex-col gap-4">
        <SectionHeader title={`Awaiting settlement (${awaiting.length})`} />
        {awaiting.length ? (
          awaiting.map((a) => (
            <SettleCard
              key={`${a.mission.vault}-${a.mission.missionId}`}
              {...a}
              xMode={xMode}
              onSettled={(result) => setSettled((s) => [{ mission: a.mission, result }, ...s])}
            />
          ))
        ) : (
          <EmptyState icon={CheckCircle2Icon} title="Nothing to settle" description="Missions show up here once their deadline passes." />
        )}
      </section>
      <section className="flex flex-col gap-4">
        <SectionHeader title={`Open (${open.length})`} description="Still running; metrics are polled automatically." />
        {open.length ? <MissionRows missions={open} /> : <p className="text-sm text-muted-foreground">No open missions.</p>}
      </section>
      <ProtocolPanel />
    </div>
  )
}

const toInput = (wire: string) => {
  const s = formatUnits(BigInt(wire), 18)
  return s.endsWith(".0") ? s.slice(0, -2) : s
}

function SettleCard({
  mission: m,
  entries,
  proposal,
  xMode,
  onSettled,
}: {
  mission: MissionSummary
  entries: Array<LeaderboardEntry>
  proposal: Array<{ account: string; quote: string; tokens: string }>
  xMode: string
  onSettled: (r: SettleResult) => void
}) {
  const qc = useQueryClient()
  const ref = { vault: m.vault, missionId: m.missionId }
  const proposalKey = JSON.stringify(proposal)
  const initial = useMemo(
    () =>
      Object.fromEntries(
        (JSON.parse(proposalKey) as typeof proposal).map((p) => [
          p.account.toLowerCase(),
          { quote: toInput(p.quote), tokens: toInput(p.tokens) },
        ])
      ),
    [proposalKey]
  )
  const [payout, setPayoutState] = useState<Record<string, { quote: string; tokens: string }>>(initial)
  const [edited, setEdited] = useState(false)
  const setPayout = (p: typeof payout) => {
    setEdited(true)
    setPayoutState(p)
  }
  // Follow the proposal (new metrics, DQs) until the admin edits it.
  useEffect(() => {
    if (!edited) setPayoutState(initial)
  }, [initial, edited])
  const invalidate = () => qc.invalidateQueries({ queryKey: ["missions"] })

  const snapshot = useMutation({
    mutationFn: () => adminSnapshotFn({ data: ref }),
    onSuccess: async (r) => {
      toast.success(`Snapshot via ${SOURCE[r.source] ?? r.source}: ${r.updated}/${r.entries} updated${r.unavailable ? `, ${r.unavailable} unavailable` : ""}`)
      await invalidate()
    },
    onError: (e) => toast.error(errMsg(e)),
  })
  const override = useMutation({
    mutationFn: (v: { account: string; override: boolean }) => adminOverrideDqFn({ data: { ...ref, ...v } }),
    onSuccess: invalidate,
    onError: (e) => toast.error(errMsg(e)),
  })

  const rows = Object.entries(payout)
  const parsed = rows.map(([account, p]) => ({ account, quote: parseAmount(p.quote || "0"), tokens: parseAmount(p.tokens || "0") }))
  const bad = parsed.some((p) => p.quote === null || p.tokens === null)
  const sumQ = parsed.reduce((a, p) => a + (p.quote ?? 0n), 0n)
  const sumT = parsed.reduce((a, p) => a + (p.tokens ?? 0n), 0n)
  const over = sumQ > BigInt(m.rewardQuote) || sumT > BigInt(m.rewardTokens)

  const settle = useMutation({
    mutationFn: () =>
      settleMissionFn({
        data: {
          ...ref,
          winners: parsed
            .filter((p) => (p.quote ?? 0n) > 0n || (p.tokens ?? 0n) > 0n)
            .map((p) => ({ account: p.account, quote: (p.quote ?? 0n).toString(), tokens: (p.tokens ?? 0n).toString() })),
        },
      }),
    onSuccess: async (r) => {
      onSettled(r)
      toast.success("Mission settled on-chain")
      setTimeout(() => void invalidate(), 3000)
    },
    onError: (e) => toast.error(errMsg(e)),
  })

  const ranked = entries.filter((e) => e.rank !== null)
  return (
    <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1">
          <Link
            to="/missions/$vault/$missionId"
            params={{ vault: m.vault, missionId: m.missionId }}
            className="truncate text-base font-medium hover:underline"
          >
            {m.title}
          </Link>
          <span className="text-xs text-muted-foreground">
            {m.character.name} <span className="font-mono">${m.character.symbol}</span> · {KPI_LABEL[m.kpi]} · ended{" "}
            <LocalTime at={m.deadline} /> · rewards <TokenAmount value={m.rewardQuote} symbol={QUOTE_SYMBOL} /> +{" "}
            <TokenAmount value={m.rewardTokens} symbol={m.character.symbol} />
          </span>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => snapshot.mutate()}
          disabled={snapshot.isPending || xMode === "none" || !entries.length}
        >
          {snapshot.isPending ? <Spinner data-icon="inline-start" /> : <CameraIcon data-icon="inline-start" />}
          Snapshot metrics
        </Button>
      </div>

      {entries.length ? (
        <div className="overflow-x-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow className="hover:bg-transparent">
                <TableHead className="w-10">#</TableHead>
                <TableHead>Entrant</TableHead>
                <TableHead className="text-right">views</TableHead>
                <TableHead className="text-right">likes</TableHead>
                <TableHead className="text-right">reposts</TableHead>
                <TableHead className="w-28" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {entries.map((e) => (
                <EntrantRow
                  key={e.account}
                  e={e}
                  kpi={m.kpi}
                  missionRef={ref}
                  onOverride={(o) => override.mutate({ account: e.account, override: o })}
                />
              ))}
            </TableBody>
          </Table>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          No entrants. Settle with no winners to return the budget (or the creator can cancel).
        </p>
      )}

      <div className="flex flex-col gap-2">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">Payout proposal</span>
          <Button variant="ghost" size="xs" onClick={() => {
              setPayoutState(initial)
              setEdited(false)
            }}>
            Reset to top 3 · 50/30/20
          </Button>
        </div>
        {ranked.length ? (
          <div className="flex flex-col divide-y rounded-md border">
            {ranked.map((e) => {
              const k = e.account.toLowerCase()
              const p = payout[k] ?? { quote: "", tokens: "" }
              return (
                <div key={k} className="flex flex-wrap items-center gap-2 px-3 py-2">
                  <span className="w-6 font-mono text-xs text-muted-foreground">{e.rank}</span>
                  <span className="min-w-28 flex-1 truncate font-mono text-sm">@{e.xHandle}</span>
                  <Input
                    aria-label={`USD for @${e.xHandle}`}
                    value={p.quote}
                    placeholder="0"
                    onChange={(ev) => setPayout({ ...payout, [k]: { ...p, quote: ev.target.value } })}
                    className="h-7 w-28 font-mono text-xs"
                  />
                  <span className="text-xs text-muted-foreground">{QUOTE_SYMBOL}</span>
                  <Input
                    aria-label={`Tokens for @${e.xHandle}`}
                    value={p.tokens}
                    placeholder="0"
                    onChange={(ev) => setPayout({ ...payout, [k]: { ...p, tokens: ev.target.value } })}
                    className="h-7 w-36 font-mono text-xs"
                  />
                  <span className="text-xs text-muted-foreground">{m.character.symbol}</span>
                </div>
              )
            })}
          </div>
        ) : null}
        <div className={cn("flex flex-wrap items-center justify-between gap-3 text-xs", over ? "text-destructive" : "text-muted-foreground")}>
          <span>
            Total <span className="font-mono">{formatAmount(sumQ)}</span> / {formatAmount(BigInt(m.rewardQuote))} {QUOTE_SYMBOL} ·{" "}
            <span className="font-mono">{formatAmount(sumT)}</span> / {formatAmount(BigInt(m.rewardTokens))} {m.character.symbol}
            {over ? " (over the reward)" : " · the rest returns to the vault"}
          </span>
          <Button onClick={() => settle.mutate()} disabled={settle.isPending || bad || over || settle.isSuccess}>
            {settle.isPending ? <Spinner data-icon="inline-start" /> : <GavelIcon data-icon="inline-start" />}
            Settle on-chain
          </Button>
        </div>
      </div>
    </div>
  )
}

function SettledResult({ mission: m, result }: SettledItem) {
  return (
    <div className="flex flex-col gap-1 rounded-lg border border-success/30 bg-success/5 p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <CheckCircle2Icon className="size-4 text-success" />
        <Link
          to="/missions/$vault/$missionId"
          params={{ vault: m.vault, missionId: m.missionId }}
          className="font-medium hover:underline"
        >
          {m.title}
        </Link>
        <Badge variant="success">{result.status}</Badge>
      </div>
      <span className="text-xs text-muted-foreground">
        {result.winnerCount} winner(s) · awarded <TokenAmount value={result.awardedQuote} symbol={QUOTE_SYMBOL} /> +{" "}
        <TokenAmount value={result.awardedTokens} symbol={m.character.symbol} /> · the rest returned to the vault
      </span>
      <span className="font-mono text-xs break-all text-muted-foreground">
        tx {result.hash} · block {result.blockNumber}
      </span>
    </div>
  )
}

function EntrantRow({
  e,
  kpi,
  missionRef,
  onOverride,
}: {
  e: LeaderboardEntry
  kpi: string
  missionRef: { vault: string; missionId: string }
  onOverride: (override: boolean) => void
}) {
  const qc = useQueryClient()
  const [editing, setEditing] = useState(false)
  const [vals, setVals] = useState({
    views: e.views?.toString() ?? "",
    likes: e.likes?.toString() ?? "",
    reposts: e.reposts?.toString() ?? "",
  })
  const save = useMutation({
    mutationFn: () => {
      const n = (s: string) => (s.trim() === "" ? null : Math.max(0, Math.floor(Number(s))))
      return setManualMetricsFn({
        data: { ...missionRef, account: e.account, views: n(vals.views), likes: n(vals.likes), reposts: n(vals.reposts), replies: e.replies },
      })
    },
    onSuccess: async () => {
      setEditing(false)
      toast.success(`Manual metrics saved for @${e.xHandle}`)
      await qc.invalidateQueries({ queryKey: ["missions"] })
    },
    onError: (err) => toast.error(errMsg(err)),
  })
  const dq = e.disqualification
  const cells = (["views", "likes", "reposts"] as const).map((k) => (
    <TableCell key={k} className={cn("text-right font-mono", k === kpi ? "" : "text-muted-foreground")}>
      {editing ? (
        <Input
          aria-label={`${KPI_UNIT[k]} for @${e.xHandle}`}
          value={vals[k]}
          inputMode="numeric"
          onChange={(ev) => setVals({ ...vals, [k]: ev.target.value.replace(/[^\d]/g, "") })}
          className="ml-auto h-7 w-24 text-right font-mono text-xs"
        />
      ) : (
        compactNumber(e[k])
      )}
    </TableCell>
  ))
  return (
    <TableRow>
      <TableCell className="font-mono text-muted-foreground">{e.rank ?? "–"}</TableCell>
      <TableCell>
        <div className="flex min-w-0 flex-col gap-0.5">
          <div className="flex flex-wrap items-center gap-1.5">
            <a href={e.tweetUrl} target="_blank" rel="noreferrer" className={cn("font-mono text-sm hover:underline", dq?.active && "line-through")}>
              @{e.xHandle}
            </a>
            {e.metricsSource ? (
              <Badge variant={e.metricsSource === "manual" ? "outline" : "muted"}>{e.metricsSource === "manual" ? "manual" : SOURCE[e.metricsSource] ?? e.metricsSource}</Badge>
            ) : (
              <Badge variant="muted">no metrics</Badge>
            )}
            {e.unavailable ? <Badge variant="warning">unavailable</Badge> : null}
          </div>
          <span className="font-mono text-xs text-muted-foreground">{truncateAddress(e.account)}</span>
          {dq ? (
            <span className={cn("text-xs", dq.active ? "text-destructive" : "text-muted-foreground")}>
              {dq.active ? "Disqualified by creator" : "DQ overridden"}: {dq.reason}
            </span>
          ) : null}
        </div>
      </TableCell>
      {cells}
      <TableCell className="text-right">
        <div className="flex justify-end gap-1">
          {editing ? (
            <>
              <Button size="xs" onClick={() => save.mutate()} disabled={save.isPending}>
                Save
              </Button>
              <Button size="xs" variant="ghost" onClick={() => setEditing(false)}>
                Cancel
              </Button>
            </>
          ) : (
            <Button size="xs" variant="ghost" onClick={() => setEditing(true)}>
              <PencilIcon data-icon="inline-start" />
              Manual
            </Button>
          )}
          {dq ? (
            <Button size="xs" variant="ghost" onClick={() => onOverride(dq.active)}>
              <ShieldCheckIcon data-icon="inline-start" />
              {dq.active ? "Override" : "Restore DQ"}
            </Button>
          ) : null}
        </div>
      </TableCell>
    </TableRow>
  )
}
