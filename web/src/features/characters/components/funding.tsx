// Owner: agent C. Funding state: progress, pledge box, your pledge, refund, backers.
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { LocalTime } from "@/components/shared/time"
import { useState } from "react"
import { parseEventLogs, type Address } from "viem"
import { RocketIcon, UndoIcon, UsersIcon } from "lucide-react"
import { toast } from "sonner"
import { characterLauncherAbi, erc20Abi, flapAddresses } from "@/contracts"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { AddressDisplay } from "@/components/shared/address"
import { Countdown } from "@/components/shared/countdown"
import { EmptyState } from "@/components/shared/empty-state"
import { TokenAmount } from "@/components/shared/token-amount"
import { WalletButton } from "@/components/wallet/wallet-button"
import { useTx } from "@/hooks/use-tx"
import { formatAmount, parseAmount, percentOf } from "@/lib/amount"
import {
  backerPriceE18,
  computeRaiseSplit,
  openingPriceE18,
  pct as bpsPct,
  useLaunchEconomics,
} from "../economics"
import { formatPrice, projectedTokens, QUOTE_SYMBOL } from "../lib"
import type { BackerRow } from "../types"
import type { useBackerState } from "../hooks"
import { GetTestUsdButton, KV, Panel } from "./common"

const PLEDGE_ERRORS = {
  SaleClosed: "The funding window has closed",
  AlreadyLaunched: "This character has already launched",
  LaunchInProgress: "A launch is in progress, try again in a moment",
  ZeroAmount: "Enter an amount",
}

export function FundingProgress({
  raised,
  target,
  backers,
  deadline,
  status,
}: {
  raised: bigint
  target: bigint
  backers: number
  deadline: number
  status: "funding" | "refunding"
}) {
  const pct = percentOf(raised, target)
  return (
    <Panel>
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline justify-between gap-3">
          <span className="tabular font-mono text-2xl font-medium tracking-tight">
            {formatAmount(raised)}
            <span className="ml-1.5 text-sm text-muted-foreground">
              {QUOTE_SYMBOL}
            </span>
          </span>
          <span className="tabular font-mono text-sm text-muted-foreground">
            {pct.toFixed(pct < 10 && pct > 0 ? 1 : 0)}%
          </span>
        </div>
        <span className="text-xs text-muted-foreground">
          pledged of{" "}
          <span className="font-mono">
            {formatAmount(target)} {QUOTE_SYMBOL}
          </span>{" "}
          target
        </span>
      </div>
      <Progress value={pct} />
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">Backers</span>
          <span className="tabular font-mono text-sm">
            {backers.toLocaleString("en-US")}
          </span>
        </div>
        <div className="flex flex-col gap-0.5">
          <span className="text-xs text-muted-foreground">
            {status === "refunding" ? "Ended" : "Time left"}
          </span>
          {status === "refunding" ? (
            <span className="font-mono text-sm">
              <LocalTime at={deadline * 1000} />
            </span>
          ) : (
            <Countdown to={deadline} className="text-sm" />
          )}
        </div>
      </div>
      <p className="text-xs text-muted-foreground">
        {status === "refunding"
          ? "The target was not reached before the deadline. Nothing launched; every backer can take their full pledge back."
          : "When pledges reach the target, the token and its pool launch in that same transaction and backers claim half of the supply pro rata. Missed target: every backer refunds in full."}
      </p>
    </Panel>
  )
}

export function PledgeBox({
  launcher,
  symbol,
  target,
  remaining,
  backer,
  onPledged,
  onLaunched,
}: {
  launcher: Address
  symbol: string
  target: bigint
  remaining: bigint
  backer: ReturnType<typeof useBackerState>
  onPledged: () => Promise<void>
  onLaunched: () => void
}) {
  const { isConnected, status: walletStatus } = useWalletAccount()
  const tx = useTx()
  const [amount, setAmount] = useState("")
  const [phase, setPhase] = useState<"idle" | "approve" | "pledge">("idle")
  const wei = parseAmount(amount)
  const balance = backer.usdBalance ?? 0n
  const allowance = backer.usdAllowance ?? 0n
  const mine = backer.contribution ?? 0n
  const capped = wei !== null && wei > remaining ? remaining : wei
  const tooMuch = wei !== null && wei > balance
  const completes = capped !== null && capped > 0n && capped === remaining
  const econ = useLaunchEconomics()
  const projected = projectedTokens(mine + (capped ?? 0n), target)
  const unitPrice = backerPriceE18(target, econ.backerTokens)
  const openPrice =
    econ.protocolRaiseBps !== undefined
      ? openingPriceE18(
          computeRaiseSplit(target, {
            ...econ,
            protocolRaiseBps: econ.protocolRaiseBps,
          }).pool,
          econ.poolToken
        )
      : null
  // Equal up to the slices' rounding dust.
  const samePrice =
    openPrice !== null &&
    (openPrice > unitPrice ? openPrice - unitPrice : unitPrice - openPrice) *
      1_000_000n <=
      unitPrice
  const sharePct = percentOf(mine + (capped ?? 0n), target)
  const busy = phase !== "idle"
  const max = balance < remaining ? balance : remaining

  async function pledge() {
    if (!capped || capped <= 0n) return
    if (allowance < capped) {
      setPhase("approve")
      const ok = await tx.send(
        {
          address: flapAddresses.usd,
          abi: erc20Abi,
          functionName: "approve",
          args: [launcher, capped],
        },
        {
          pending: `Approving ${formatAmount(capped)} USD…`,
          success: "USD approved",
        }
      )
      await backer.refetch()
      if (!ok) {
        setPhase("idle")
        return
      }
    }
    setPhase("pledge")
    const rcpt = await tx.send(
      {
        address: launcher,
        abi: characterLauncherAbi,
        functionName: "contribute",
        args: [capped],
      },
      {
        pending: completes
          ? `Pledging and launching $${symbol}…`
          : `Pledging ${formatAmount(capped)} USD…`,
        success: false,
        errors: PLEDGE_ERRORS,
      }
    )
    setPhase("idle")
    if (!rcpt) return
    const launched = parseEventLogs({
      abi: characterLauncherAbi,
      eventName: "Launched",
      logs: rcpt.logs,
    }).length
    setAmount("")
    await onPledged()
    if (launched) {
      toast.success(`Target reached: $${symbol} launched`)
      onLaunched()
    } else toast.success(`Pledged ${formatAmount(capped)} USD to $${symbol}`)
  }

  if (walletStatus === "reconnecting" || walletStatus === "connecting") {
    return <Skeleton className="h-72 w-full rounded-lg" />
  }
  if (!isConnected) {
    return (
      <Panel title="Pledge">
        <p className="text-sm text-muted-foreground">
          Connect a wallet to back this character.
        </p>
        <WalletButton />
      </Panel>
    )
  }

  return (
    <Panel
      title="Pledge"
      action={
        <span className="text-xs text-muted-foreground">
          Balance{" "}
          <TokenAmount
            value={backer.usdBalance ?? null}
            symbol={QUOTE_SYMBOL}
            maxFractionDigits={2}
            className="text-foreground"
          />
        </span>
      }
    >
      <InputGroup>
        <InputGroupInput
          inputMode="decimal"
          placeholder="0.00"
          className="font-mono"
          aria-label="Pledge amount in USD"
          value={amount}
          disabled={busy}
          onChange={(e) => setAmount(e.target.value)}
        />
        <InputGroupAddon align="inline-end">
          <InputGroupText className="font-mono">{QUOTE_SYMBOL}</InputGroupText>
          <InputGroupButton
            size="xs"
            variant="secondary"
            disabled={busy || max <= 0n}
            onClick={() =>
              setAmount(
                formatAmount(max, {
                  compact: false,
                  maxFractionDigits: 18,
                }).replace(/,/g, "")
              )
            }
          >
            Max
          </InputGroupButton>
        </InputGroupAddon>
      </InputGroup>
      <div className="flex flex-col gap-1.5">
        <KV
          k="Still needed"
          v={
            <TokenAmount
              value={remaining}
              symbol={QUOTE_SYMBOL}
              maxFractionDigits={2}
            />
          }
        />
        <KV
          k="Price per token"
          v={
            <span className="font-mono">
              {formatPrice(unitPrice)}{" "}
              <span className="text-muted-foreground">{QUOTE_SYMBOL}</span>
            </span>
          }
        />
        <KV
          k="Your allocation"
          v={
            <span className="font-mono">
              {formatAmount(projected)}{" "}
              <span className="text-muted-foreground">${symbol}</span>
            </span>
          }
        />
        <KV
          k="Share of backer tokens"
          v={
            <span className="font-mono">
              {sharePct.toFixed(sharePct < 1 ? 2 : 1)}% of{" "}
              {formatAmount(econ.backerTokens)}
            </span>
          }
        />
      </div>
      {samePrice ? (
        <p className="text-xs text-muted-foreground">
          Backers pay the same price per token as the pool opens at: the target
          buys {bpsPct((econ.backerTokens * 10_000n) / econ.totalSupply)} of supply,
          and the pool opens with{" "}
          {bpsPct((econ.poolToken * 10_000n) / econ.totalSupply)} of supply against
          the matching share of the raise.
        </p>
      ) : null}
      {wei !== null && wei > remaining ? (
        <p className="text-xs text-muted-foreground">
          Capped at the remaining {formatAmount(remaining)} USD; only that much
          is pulled.
        </p>
      ) : null}
      {completes && !tooMuch ? (
        <p className="flex items-start gap-2 rounded-md bg-primary/5 p-2.5 text-xs text-primary">
          <RocketIcon className="mt-px size-3.5 shrink-0" />
          This pledge completes the raise. The token and pool launch in the same
          transaction (it uses more gas than a normal pledge).
        </p>
      ) : null}
      {tooMuch ? (
        <p className="text-xs text-destructive">More than your USD balance.</p>
      ) : null}
      <Button
        size="lg"
        disabled={busy || !capped || capped <= 0n || tooMuch}
        onClick={() => void pledge()}
      >
        {busy ? (
          <>
            <Spinner data-icon="inline-start" />
            {phase === "approve"
              ? "Approving USD…"
              : completes
                ? "Launching…"
                : "Pledging…"}
          </>
        ) : capped && allowance < capped ? (
          "Approve and pledge"
        ) : completes ? (
          `Pledge and launch $${symbol}`
        ) : (
          "Pledge"
        )}
      </Button>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <span className="text-xs text-muted-foreground">
          Testnet stablecoin, free to mint.
        </span>
        <GetTestUsdButton
          amount={remaining > 0n ? remaining : undefined}
          onMinted={() => backer.refetch().then(() => undefined)}
        />
      </div>
    </Panel>
  )
}

export function YourPledge({
  symbol,
  target,
  contribution,
}: {
  symbol: string
  target: bigint
  contribution: bigint
}) {
  if (contribution <= 0n) return null
  return (
    <Panel title="Your pledge">
      <KV
        k="Pledged"
        v={<TokenAmount value={contribution} symbol={QUOTE_SYMBOL} />}
      />
      <KV
        k="Tokens at launch"
        v={
          <span className="font-mono">
            {formatAmount(projectedTokens(contribution, target))}{" "}
            <span className="text-muted-foreground">${symbol}</span>
          </span>
        }
      />
    </Panel>
  )
}

export function RefundCard({
  launcher,
  contribution,
  onRefunded,
}: {
  launcher: Address
  contribution: bigint
  onRefunded: () => Promise<void>
}) {
  const tx = useTx()
  return (
    <Panel title="Refund">
      {contribution > 0n ? (
        <>
          <p className="text-sm text-muted-foreground">
            The deadline passed without reaching the target. Take your full
            pledge back.
          </p>
          <KV
            k="Refundable"
            v={<TokenAmount value={contribution} symbol={QUOTE_SYMBOL} />}
          />
          <Button
            size="lg"
            disabled={tx.isPending}
            onClick={() =>
              void tx.send(
                {
                  address: launcher,
                  abi: characterLauncherAbi,
                  functionName: "refund",
                },
                {
                  pending: "Refunding…",
                  success: `Refunded ${formatAmount(contribution)} USD`,
                  errors: {
                    RefundUnavailable: "Refunds open after the deadline",
                    NothingToRefund: "Nothing to refund",
                  },
                  onSuccess: onRefunded,
                }
              )
            }
          >
            {tx.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <UndoIcon data-icon="inline-start" />
            )}
            Refund {formatAmount(contribution)} USD
          </Button>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">
          The deadline passed without reaching the target. This wallet has
          nothing to refund.
        </p>
      )}
    </Panel>
  )
}

export function BackersList({
  backers,
  target,
  symbol,
  me,
  loading,
}: {
  backers: Array<BackerRow> | undefined
  target: bigint
  symbol: string
  me?: string
  loading?: boolean
}) {
  if (loading) {
    return (
      <div className="flex flex-col gap-2">
        {Array.from({ length: 3 }).map((_, i) => (
          <Skeleton key={i} className="h-11 w-full" />
        ))}
      </div>
    )
  }
  if (!backers?.length) {
    return (
      <EmptyState
        icon={UsersIcon}
        title="No backers yet"
        description="Pledges show up here once they are indexed."
      />
    )
  }
  return (
    <div
      role="list"
      className="divide-y overflow-hidden rounded-lg border bg-card"
    >
      {backers.map((b) => {
        const net = BigInt(b.net)
        const amount = b.refunded ? BigInt(b.pledged) : net
        const isMe = !!me && me.toLowerCase() === b.account.toLowerCase()
        return (
          <div
            role="listitem"
            key={b.account}
            className="flex items-center gap-3 px-3 py-2.5 sm:px-4"
          >
            <AddressDisplay
              address={b.account}
              label={isMe ? "You" : undefined}
              copy={false}
              className="min-w-0 flex-1 text-sm"
            />
            {b.refunded ? (
              <span className="text-xs text-muted-foreground">refunded</span>
            ) : null}
            <div className="w-28 shrink-0 text-right">
              <div className="tabular font-mono text-sm">
                {formatAmount(amount)}{" "}
                <span className="text-muted-foreground">USD</span>
              </div>
              <div className="hidden text-[0.7rem] text-muted-foreground sm:block">
                {formatAmount(projectedTokens(amount, target))} ${symbol}
              </div>
            </div>
            <div className="hidden w-14 shrink-0 text-right font-mono text-xs text-muted-foreground sm:block">
              {percentOf(amount, target).toFixed(1)}%
            </div>
          </div>
        )
      })}
    </div>
  )
}
