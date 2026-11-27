// Owner: agent S (studio budget). Mounted by agent L on /creator (one per character).
// The character's on-chain studio budget (funded / drawn / spendable), drop cadence, the
// creator's standing direction for the drop director, "Run a drop now", "Top up studio budget"
// (approve + MissionVault.fundStudio from the creator's wallet) and the draw history. Admins
// also get "Settle now". Renders nothing for viewers who are neither the creator nor an admin.
import { useEffect, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { useReadContracts } from "wagmi"
import {
  CoinsIcon,
  ExternalLinkIcon,
  FilmIcon,
  ImageIcon,
  LandmarkIcon,
  WandSparklesIcon,
} from "lucide-react"
import { toast } from "sonner"
import { formatUnits, type Address } from "viem"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { StatTile } from "@/components/shared/stat-tile"
import { TimeAgo } from "@/components/shared/time"
import { erc20Abi, flapAddresses, missionVaultAbi } from "@/contracts"
import { useHydrated } from "@/hooks/use-hydrated"
import { useTx } from "@/hooks/use-tx"
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { formatAmount, parseAmount } from "@/lib/amount"
import { CHAIN_ENV, EXPLORER_AVAILABLE, explorerTxUrl } from "@/lib/chain"
import { useSession } from "@/lib/session"
import { cn } from "@/lib/utils"
import {
  DROP_CADENCE,
  MAX_DIRECTION_LENGTH,
  generationPrice,
  DROP_TIER,
  usd,
} from "./config"
import {
  pendingDropsQuery,
  runDropNowFn,
  setStudioDirectionFn,
  settleStudioNowFn,
  studioDrawsQuery,
  studioStatusQuery,
} from "./functions"
import { errorMessage, usdLabel } from "./components/format"
import { stageLabel } from "./components/generation-media"
import type { StudioStatusDto } from "./types"

const DEV = import.meta.env.DEV
const USD = flapAddresses.usd as Address
const TOPUP_PRESETS = ["10", "50", "200"] as const

export type CreatorStudioCardProps = {
  /** Launcher address of the character (the character's primary key across the app). */
  launcher: Address
}

export function CreatorStudioCard({ launcher }: CreatorStudioCardProps) {
  const { user } = useSession()
  const hydrated = useHydrated()
  const q = useQuery({ ...studioStatusQuery(launcher), enabled: !!user })
  const s = q.data

  if (!user || !hydrated) return null
  if (q.isPending)
    return (
      <Card>
        <CardHeader>
          <Skeleton className="h-5 w-40" />
          <Skeleton className="h-4 w-64" />
        </CardHeader>
        <CardContent className="grid grid-cols-3 gap-4">
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
          <Skeleton className="h-10" />
        </CardContent>
      </Card>
    )
  if (q.isError)
    return (
      <Card>
        <CardHeader>
          <CardTitle>Studio budget</CardTitle>
          <CardDescription className="text-destructive">
            {q.error.message}
          </CardDescription>
          <CardAction>
            <Button
              variant="outline"
              size="sm"
              onClick={() => void q.refetch()}
            >
              Retry
            </Button>
          </CardAction>
        </CardHeader>
      </Card>
    )
  if (!s || !s.me || (!s.me.isCreator && !s.me.isAdmin)) return null

  if (!s.launched)
    return (
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <WandSparklesIcon className="size-4 text-muted-foreground" />
            Studio
          </CardTitle>
          <CardDescription>
            The studio opens when {s.name} launches: 10% of the raise funds its
            budget, and 10% of trading tax keeps it topped up.
          </CardDescription>
        </CardHeader>
      </Card>
    )

  const t = s.today
  return (
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <WandSparklesIcon className="size-4 text-muted-foreground" />
          Studio budget
        </CardTitle>
        <CardDescription>
          Pays, at cost, for {s.name}&apos;s daily drops and for what backers
          and holders prompt. Funded by 10% of the raise and 10% of trading tax.
        </CardDescription>
        {!s.me.isCreator ? (
          <CardAction>
            <Badge variant="outline">admin view</Badge>
          </CardAction>
        ) : null}
      </CardHeader>
      <CardContent className="flex flex-col gap-6">
        <div className="grid grid-cols-3 gap-4">
          <StatTile
            label="Funded"
            value={usdLabel(s.budget.funded, 2)}
            hint="all time"
          />
          <StatTile
            label="Drawn"
            value={usdLabel(s.budget.drawn, 4)}
            hint="paid for inference"
          />
          <StatTile
            label="Available"
            value={usdLabel(s.budget.available, 2)}
            tone="primary"
            hint={
              BigInt(s.budget.undrawn) > 0n
                ? `${usdLabel(s.budget.undrawn)} pending draw`
                : "spendable now"
            }
          />
        </div>

        <Cadence status={s} />

        {t ? (
          <div className="grid grid-cols-2 gap-4 text-sm">
            <StatTile
              label="Drops today"
              value={`${usdLabel(t.dropSpent)} / ${usdLabel(t.dropCap, 2)}`}
              hint={`${t.dropsToday} made`}
            />
            <StatTile
              label="Community today"
              value={`${usdLabel(t.communitySpent)} / ${usdLabel(t.communityCap, 2)}`}
              hint="resets 00:00 UTC"
            />
          </div>
        ) : null}

        <DirectionEditor launcher={launcher} initial={s.direction ?? ""} />
        <RunDrop launcher={launcher} />
        <TopUp launcher={launcher} vault={s.vault as Address} />
        <Draws launcher={launcher} isAdmin={s.me.isAdmin} />
      </CardContent>
    </Card>
  )
}

function Cadence({ status }: { status: StudioStatusDto }) {
  const available = Number(formatUnits(BigInt(status.budget.available), 18))
  const current = DROP_CADENCE.find((r) => available >= r.minBudgetUsd)
  const t = status.today
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">
          {t && t.dropsPerDay
            ? `${t.dropsPerDay} drop${t.dropsPerDay === 1 ? "" : "s"} a day at the current budget`
            : "Drops paused: the budget is too low"}
        </span>
        <span className="text-xs text-muted-foreground">
          more budget → more drops
        </span>
      </div>
      <div className="flex flex-wrap gap-1">
        {[...DROP_CADENCE].reverse().map((r) => (
          <span
            key={r.minBudgetUsd}
            className={cn(
              "rounded-md border px-2 py-1 font-mono text-[0.7rem] text-muted-foreground",
              current === r && "border-primary text-primary"
            )}
            title={`${r.dropsPerDay} drops/day (${r.videosPerDay} video) from $${r.minBudgetUsd.toLocaleString("en-US")}`}
          >
            $
            {r.minBudgetUsd >= 1000
              ? `${r.minBudgetUsd / 1000}k`
              : r.minBudgetUsd}
            + → {r.dropsPerDay}
            {r.videosPerDay ? `·${r.videosPerDay}v` : ""}
          </span>
        ))}
      </div>
    </div>
  )
}

function DirectionEditor({
  launcher,
  initial,
}: {
  launcher: Address
  initial: string
}) {
  const qc = useQueryClient()
  const [text, setText] = useState(initial)
  useEffect(() => setText(initial), [initial])
  const save = useMutation({
    mutationFn: () =>
      setStudioDirectionFn({ data: { launcher, direction: text } }),
    onSuccess: () => {
      toast.success("Direction saved. The next drops follow it.")
      void qc.invalidateQueries({
        queryKey: ["studio", "status", launcher.toLowerCase()],
      })
    },
    onError: (e) => toast.error(errorMessage(e, "Could not save")),
  })
  const dirty = text.trim() !== initial.trim()
  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between">
        <span className="text-sm font-medium">Standing direction</span>
        <span className="font-mono text-xs text-muted-foreground tabular-nums">
          {text.length}/{MAX_DIRECTION_LENGTH}
        </span>
      </div>
      <Textarea
        value={text}
        maxLength={MAX_DIRECTION_LENGTH}
        rows={3}
        onChange={(e) => setText(e.target.value)}
        placeholder="e.g. Cozy slice-of-life scenes, pastel palette, always with the red scarf. Lean into this week's beach mission."
        className="text-sm"
        aria-label="Standing direction"
      />
      <p className="text-xs text-muted-foreground">
        The drop director (an LLM) reads this with the character, its looks and
        the themes of your open missions, then writes each scene and a suggested
        caption.
      </p>
      <Button
        size="sm"
        variant="outline"
        className="self-start"
        disabled={!dirty || save.isPending}
        onClick={() => save.mutate()}
      >
        {save.isPending ? <Spinner data-icon="inline-start" /> : null}
        Save direction
      </Button>
    </div>
  )
}

function RunDrop({ launcher }: { launcher: Address }) {
  const qc = useQueryClient()
  const [kind, setKind] = useState<"image" | "video">("image")
  const [mock, setMock] = useState<boolean>(DEV)
  const pending = useQuery(pendingDropsQuery(launcher))
  const run = useMutation({
    mutationFn: () =>
      runDropNowFn({ data: { launcher, kind, mock: DEV ? mock : undefined } }),
    onSuccess: (g) => {
      toast.success("Drop started", {
        description: `${usdLabel(g.cost)} reserved. It shows up in the drops feed when ready.`,
      })
      void qc.invalidateQueries({ queryKey: ["studio"] })
    },
    onError: (e) => toast.error(errorMessage(e, "Could not start a drop")),
  })
  const prevCount = pending.data?.length ?? 0
  useEffect(() => {
    if (prevCount === 0)
      void qc.invalidateQueries({ queryKey: ["studio", "drops"] })
  }, [prevCount, qc])
  return (
    <div className="flex flex-col gap-2 border-t pt-5">
      <span className="text-sm font-medium">Run a drop now</span>
      <div className="flex flex-wrap items-center gap-2">
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          spacing={0}
          value={kind}
          onValueChange={(v) => v && setKind(v as "image" | "video")}
          aria-label="Drop type"
        >
          <ToggleGroupItem value="image" className="gap-1.5 px-3">
            <ImageIcon /> Image
            <span className="font-mono text-[0.7rem] text-muted-foreground">
              {usdLabel(generationPrice("image", DROP_TIER))}
            </span>
          </ToggleGroupItem>
          <ToggleGroupItem value="video" className="gap-1.5 px-3">
            <FilmIcon /> Video
            <span className="font-mono text-[0.7rem] text-muted-foreground">
              {usdLabel(generationPrice("video", DROP_TIER))}
            </span>
          </ToggleGroupItem>
        </ToggleGroup>
        <Button size="sm" disabled={run.isPending} onClick={() => run.mutate()}>
          {run.isPending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <WandSparklesIcon data-icon="inline-start" />
          )}
          Run a drop now
        </Button>
        {DEV ? (
          <label className="ml-auto flex items-center gap-2 text-xs text-muted-foreground">
            Mock provider
            <Switch
              checked={mock}
              onCheckedChange={setMock}
              aria-label="Use mock provider"
            />
          </label>
        ) : null}
      </div>
      {pending.data?.length ? (
        <ul className="flex flex-col gap-1 text-xs text-muted-foreground">
          {pending.data.map((g) => (
            <li key={g.id} className="flex items-center gap-2">
              <Spinner className="size-3" />
              <span className="font-mono">{g.kind}</span>
              <span>{stageLabel(g)}…</span>
              <span className="ml-auto font-mono">
                <TimeAgo at={g.createdAt} suffix />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          Counts against the budget like a scheduled drop (plus a fraction of a
          cent for the director). Scheduled drops keep their own cadence.
        </p>
      )}
    </div>
  )
}

function TopUp({ launcher, vault }: { launcher: Address; vault: Address }) {
  const qc = useQueryClient()
  const { address } = useWalletAccount()
  const [amountText, setAmountText] = useState("50")
  const approveTx = useTx()
  const fundTx = useTx()
  const mintTx = useTx()
  const reads = useReadContracts({
    allowFailure: false,
    contracts: address
      ? [
          {
            address: USD,
            abi: erc20Abi,
            functionName: "balanceOf",
            args: [address],
          },
          {
            address: USD,
            abi: erc20Abi,
            functionName: "allowance",
            args: [address, vault],
          },
        ]
      : [],
    query: { enabled: !!address, refetchInterval: 15_000 },
  })
  const walletUsd = reads.data?.[0]
  const allowance = reads.data?.[1]
  const amount = parseAmount(amountText)
  const valid = amount !== null && amount > 0n
  const short = valid && walletUsd !== undefined && walletUsd < amount
  const busy = approveTx.isPending || fundTx.isPending

  async function topUp() {
    if (!valid || !address) return
    if (allowance === undefined || allowance < amount) {
      const ok = await approveTx.send(
        {
          address: USD,
          abi: erc20Abi,
          functionName: "approve",
          args: [vault, amount],
        },
        { pending: "Approving test USD…", success: false }
      )
      if (!ok) return
      await reads.refetch()
    }
    const r = await fundTx.send(
      {
        address: vault,
        abi: missionVaultAbi,
        functionName: "fundStudio",
        args: [amount],
      },
      {
        pending: "Funding the studio…",
        success: `Added ${formatAmount(amount)} USD to the studio budget`,
        errors: { ZeroAmount: "Enter an amount above zero" },
      }
    )
    if (r) {
      void reads.refetch()
      void qc.invalidateQueries({
        queryKey: ["studio", "status", launcher.toLowerCase()],
      })
    }
  }

  return (
    <div className="flex flex-col gap-2 border-t pt-5">
      <div className="flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium">Top up studio budget</span>
        <span className="text-xs text-muted-foreground">
          Wallet:{" "}
          <span className="font-mono">
            {walletUsd === undefined
              ? "—"
              : `${formatAmount(walletUsd, { maxFractionDigits: 2 })} USD`}
          </span>
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="w-40">
          <InputGroupInput
            inputMode="decimal"
            value={amountText}
            onChange={(e) => setAmountText(e.target.value)}
            aria-label="Amount (USD)"
            className="font-mono"
          />
          <InputGroupAddon align="inline-end">USD</InputGroupAddon>
        </InputGroup>
        {TOPUP_PRESETS.map((p) => (
          <Button
            key={p}
            variant="ghost"
            size="xs"
            onClick={() => setAmountText(p)}
          >
            {p}
          </Button>
        ))}
        <Button
          size="sm"
          className="ml-auto"
          disabled={!address || !valid || short || busy}
          onClick={() => void topUp()}
        >
          {busy ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <LandmarkIcon data-icon="inline-start" />
          )}
          {approveTx.isPending
            ? "Approving…"
            : fundTx.isPending
              ? "Funding…"
              : allowance !== undefined && valid && allowance < amount
                ? "Approve & fund"
                : "Fund studio"}
        </Button>
      </div>
      {short ? (
        <div className="flex items-center justify-between gap-2 rounded-lg bg-muted/70 px-3 py-2 text-xs text-muted-foreground">
          Not enough test USD in this wallet.
          {CHAIN_ENV === "local" || CHAIN_ENV === "testnet" ? (
            <Button
              size="xs"
              variant="outline"
              disabled={mintTx.isPending || !address}
              onClick={async () => {
                if (!address) return
                await mintTx.send(
                  {
                    address: USD,
                    abi: erc20Abi,
                    functionName: "mint",
                    args: [address, usd("500")],
                  },
                  {
                    pending: "Minting test USD…",
                    success: "Minted 500 test USD",
                    onSuccess: () => void reads.refetch(),
                  }
                )
              }}
            >
              <CoinsIcon data-icon="inline-start" />
              Get 500 test USD
            </Button>
          ) : null}
        </div>
      ) : (
        <p className="text-xs text-muted-foreground">
          Anyone can call fundStudio on the vault: 100% of it goes to the studio
          budget. More budget means more drops and a higher community cap.
        </p>
      )}
    </div>
  )
}

function Draws({ launcher, isAdmin }: { launcher: Address; isAdmin: boolean }) {
  const qc = useQueryClient()
  const q = useQuery(studioDrawsQuery(launcher))
  const settle = useMutation({
    mutationFn: () => settleStudioNowFn({ data: { launcher } }),
    onSuccess: (r) => {
      const d = r.draws.find((x) => x.launcher === launcher.toLowerCase())
      if (!d)
        toast.message(
          "Nothing to settle: no confirmed spend waiting to be drawn."
        )
      else if (d.status === "confirmed")
        toast.success(`Drew ${usdLabel(d.amount)} from the studio budget`)
      else toast.message(`Draw ${d.status}${d.error ? `: ${d.error}` : ""}`)
      void qc.invalidateQueries({ queryKey: ["studio"] })
    },
    onError: (e) => toast.error(errorMessage(e, "Settle failed")),
  })
  return (
    <div className="flex flex-col gap-2 border-t pt-5">
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">Draws</span>
        {isAdmin ? (
          <Button
            size="xs"
            variant="outline"
            disabled={settle.isPending}
            onClick={() => settle.mutate()}
          >
            {settle.isPending ? <Spinner data-icon="inline-start" /> : null}
            Settle now
          </Button>
        ) : null}
      </div>
      {q.data?.length ? (
        <ul className="flex flex-col divide-y rounded-lg border text-xs">
          {q.data.map((d) => (
            <li key={d.id} className="flex items-center gap-3 px-3 py-2">
              <span className="font-mono">{usdLabel(d.amount)}</span>
              <span className="text-muted-foreground">
                {d.generationCount} generation
                {d.generationCount === 1 ? "" : "s"}
              </span>
              <Badge
                variant={
                  d.status === "confirmed"
                    ? "success"
                    : d.status === "failed"
                      ? "muted"
                      : "accent"
                }
              >
                {d.status}
              </Badge>
              <span className="ml-auto flex items-center gap-2 text-muted-foreground">
                {d.txHash ? (
                  EXPLORER_AVAILABLE ? (
                    <a
                      href={explorerTxUrl(d.txHash)}
                      target="_blank"
                      rel="noreferrer"
                      className="flex items-center gap-1 font-mono hover:text-foreground"
                    >
                      {d.txHash.slice(0, 10)}…
                      <ExternalLinkIcon className="size-3" />
                    </a>
                  ) : (
                    <span className="font-mono" title={d.txHash}>
                      {d.txHash.slice(0, 10)}…
                    </span>
                  )
                ) : null}
                <TimeAgo at={d.createdAt} suffix />
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-xs text-muted-foreground">
          The platform draws confirmed spend from the vault (drawStudio) every
          few minutes to pay for inference. Nothing drawn yet.
        </p>
      )}
    </div>
  )
}
