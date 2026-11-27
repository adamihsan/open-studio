// Owner: agent E. Mission entrant leaderboard (+ creator disqualification controls).
import { LocalTime } from "@/components/shared/time"
import { useMutation, useQueryClient } from "@tanstack/react-query"
import { BanIcon, ExternalLinkIcon, RotateCcwIcon, UsersIcon } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import { AddressDisplay, truncateAddress } from "@/components/shared/address"
import { EmptyState } from "@/components/shared/empty-state"
import { MediaThumb } from "@/components/shared/media-card"
import { TokenAmount } from "@/components/shared/token-amount"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field"
import { Spinner } from "@/components/ui/spinner"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Textarea } from "@/components/ui/textarea"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { compactNumber, KPI_UNIT, QUOTE_SYMBOL, type MissionKpi } from "../lib"
import type { LeaderboardEntry } from "../missions.server"
import { disqualifyFn, undoDisqualifyFn } from "../functions"

const SOURCE_LABEL: Record<string, string> = { x_api: "X API", dev_stub: "dev stub", manual: "manual" }

export function MetricsSourceNote({ entries }: { entries: ReadonlyArray<LeaderboardEntry> }) {
  const sources = [...new Set(entries.map((e) => e.metricsSource).filter(Boolean))] as Array<string>
  const last = entries.map((e) => e.metricsAt).filter(Boolean).sort().at(-1)
  if (!last) return <span className="text-xs text-muted-foreground">Metrics not fetched yet</span>
  return (
    <span className="text-xs text-muted-foreground">
      Metrics via {sources.map((s) => SOURCE_LABEL[s] ?? s).join(" + ")} · updated{" "}
      <LocalTime at={last} options={{ hour: "numeric", minute: "2-digit" }} />
    </span>
  )
}

export function Leaderboard({
  vault,
  missionId,
  kpi,
  entries,
  symbol,
  settled,
  canModerate,
  viewer,
}: {
  vault: string
  missionId: string
  kpi: MissionKpi
  entries: ReadonlyArray<LeaderboardEntry>
  symbol: string
  settled: boolean
  canModerate: boolean
  viewer?: string
}) {
  const qc = useQueryClient()
  const [dqTarget, setDqTarget] = useState<LeaderboardEntry | null>(null)
  const undo = useMutation({
    mutationFn: (account: string) => undoDisqualifyFn({ data: { vault, missionId, account } }),
    onSuccess: async () => {
      toast.success("Disqualification removed")
      await qc.invalidateQueries({ queryKey: ["missions"] })
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  })

  if (!entries.length) {
    return (
      <EmptyState
        icon={UsersIcon}
        title="No entrants yet"
        description="Be the first: post about the character on X and submit the link."
      />
    )
  }
  const viewsMissing = kpi === "views" && entries.every((e) => e.views === null)
  const others = (["views", "likes", "reposts"] as const).filter((k) => k !== kpi)

  return (
    <div className="flex flex-col gap-2">
      {viewsMissing && entries.some((e) => e.metricsAt) ? (
        <p className="text-xs text-warning">
          X is not reporting views for these posts yet; ranking falls back to join order until it does.
        </p>
      ) : null}
      <div className="overflow-hidden rounded-lg border bg-card">
        <Table>
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className="w-12 pl-4">#</TableHead>
              <TableHead>Entrant</TableHead>
              <TableHead className="hidden sm:table-cell">Post</TableHead>
              <TableHead className="text-right">{KPI_UNIT[kpi]}</TableHead>
              {others.map((k) => (
                <TableHead key={k} className="hidden text-right md:table-cell">
                  {KPI_UNIT[k]}
                </TableHead>
              ))}
              {settled ? <TableHead className="text-right">Reward</TableHead> : null}
              {canModerate && !settled ? <TableHead className="w-10" /> : null}
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((e) => {
              const dq = e.disqualification?.active ? e.disqualification : null
              const isMe = viewer && viewer.toLowerCase() === e.account.toLowerCase()
              return (
                <TableRow key={e.account} className={cn(isMe && "bg-primary/5")}>
                  <TableCell className="pl-4 font-mono text-muted-foreground">
                    {e.rank ?? "–"}
                  </TableCell>
                  <TableCell className="max-w-0 min-w-36">
                    <div className={cn("flex min-w-0 flex-col gap-0.5", dq && "opacity-60")}>
                      <div className="flex min-w-0 items-center gap-1.5">
                        <a
                          href={e.tweetUrl}
                          target="_blank"
                          rel="noreferrer"
                          className={cn("truncate font-mono text-sm hover:underline", dq && "line-through")}
                        >
                          @{e.xHandle}
                        </a>
                        {isMe ? <Badge variant="accent">you</Badge> : null}
                        {e.unavailable ? <Badge variant="muted">post unavailable</Badge> : null}
                        {e.metricsSource === "manual" ? <Badge variant="outline">manual</Badge> : null}
                      </div>
                      <span className="truncate font-mono text-xs text-muted-foreground">
                        {truncateAddress(e.account)}
                      </span>
                      {e.disqualification ? (
                        <span className={cn("text-xs whitespace-normal", dq ? "text-destructive" : "text-muted-foreground")}>
                          {dq ? "Disqualified" : "Disqualification overridden by admin"}: {e.disqualification.reason}{" "}
                          <span className="font-mono">· by {truncateAddress(e.disqualification.by)}</span>
                        </span>
                      ) : null}
                    </div>
                  </TableCell>
                  <TableCell className="hidden sm:table-cell">
                    <div className="flex items-center gap-2">
                      {e.generation ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <a href={e.generation.url ?? "#"} target="_blank" rel="noreferrer">
                              <MediaThumb
                                src={e.generation.url}
                                kind={e.generation.kind === "video" ? "video" : "image"}
                                seed={e.generation.id}
                                className="size-8 rounded"
                              />
                            </a>
                          </TooltipTrigger>
                          <TooltipContent className="max-w-64">Uses: {e.generation.prompt || "a studio generation"}</TooltipContent>
                        </Tooltip>
                      ) : null}
                      <Button variant="ghost" size="icon-xs" asChild>
                        <a href={e.tweetUrl} target="_blank" rel="noreferrer" aria-label="Open post on X">
                          <ExternalLinkIcon />
                        </a>
                      </Button>
                    </div>
                  </TableCell>
                  <TableCell className={cn("text-right font-mono", dq && "line-through opacity-60")}>
                    {compactNumber(e[kpi])}
                  </TableCell>
                  {others.map((k) => (
                    <TableCell
                      key={k}
                      className={cn("hidden text-right font-mono text-muted-foreground md:table-cell", dq && "line-through")}
                    >
                      {compactNumber(e[k])}
                    </TableCell>
                  ))}
                  {settled ? (
                    <TableCell className="text-right">
                      {e.rewardQuote !== "0" || e.rewardTokens !== "0" ? (
                        <div className="flex flex-col items-end text-xs">
                          <TokenAmount value={e.rewardQuote} symbol={QUOTE_SYMBOL} />
                          <TokenAmount value={e.rewardTokens} symbol={symbol} className="text-muted-foreground" />
                          {e.claimed ? <span className="text-success">claimed</span> : null}
                        </div>
                      ) : (
                        <span className="text-muted-foreground">–</span>
                      )}
                    </TableCell>
                  ) : null}
                  {canModerate && !settled ? (
                    <TableCell className="pr-3">
                      {e.disqualification ? (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="Undo disqualification"
                              disabled={undo.isPending}
                              onClick={() => undo.mutate(e.account)}
                            >
                              <RotateCcwIcon />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Undo disqualification</TooltipContent>
                        </Tooltip>
                      ) : (
                        <Tooltip>
                          <TooltipTrigger asChild>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label="Disqualify entry"
                              onClick={() => setDqTarget(e)}
                            >
                              <BanIcon />
                            </Button>
                          </TooltipTrigger>
                          <TooltipContent>Disqualify</TooltipContent>
                        </Tooltip>
                      )}
                    </TableCell>
                  ) : null}
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </div>
      <DisqualifyDialog vault={vault} missionId={missionId} target={dqTarget} onClose={() => setDqTarget(null)} />
    </div>
  )
}

function DisqualifyDialog({
  vault,
  missionId,
  target,
  onClose,
}: {
  vault: string
  missionId: string
  target: LeaderboardEntry | null
  onClose: () => void
}) {
  const qc = useQueryClient()
  const [reason, setReason] = useState("")
  const dq = useMutation({
    mutationFn: () => disqualifyFn({ data: { vault, missionId, account: target!.account, reason } }),
    onSuccess: async () => {
      toast.success(`@${target?.xHandle} disqualified`)
      setReason("")
      onClose()
      await qc.invalidateQueries({ queryKey: ["missions"] })
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Failed"),
  })
  return (
    <Dialog open={!!target} onOpenChange={(o) => !o && onClose()}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Disqualify @{target?.xHandle}</DialogTitle>
          <DialogDescription>
            The entry stays visible, struck through with your reason, and is excluded from ranking and payouts. You can
            undo this until the mission is settled.
          </DialogDescription>
        </DialogHeader>
        {target ? (
          <div className="flex items-center gap-2 text-xs text-muted-foreground">
            <AddressDisplay address={target.account} explorer={false} />
          </div>
        ) : null}
        <Field>
          <FieldLabel htmlFor="dq-reason">Reason</FieldLabel>
          <Textarea
            id="dq-reason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={280}
            placeholder="e.g. The post doesn't feature the character"
          />
          <FieldDescription>Required, shown publicly.</FieldDescription>
        </Field>
        <DialogFooter>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button variant="destructive" disabled={reason.trim().length < 3 || dq.isPending} onClick={() => dq.mutate()}>
            {dq.isPending ? <Spinner data-icon="inline-start" /> : <BanIcon data-icon="inline-start" />}
            Disqualify
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
