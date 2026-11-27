// Owner: agent C. Live state: trade box, claim, recent trades, token facts, studio CTA.
import { licenceById } from "../rights"
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { useState } from "react"
import { Link } from "@tanstack/react-router"
import type { Address } from "viem"
import {
  ArrowDownIcon,
  ArrowLeftRightIcon,
  ExternalLinkIcon,
  GiftIcon,
  SettingsIcon,
  SparklesIcon,
} from "lucide-react"
import {
  characterLauncherAbi,
  erc20Abi,
  flapAddresses,
  uniswapV2RouterAbi,
} from "@/contracts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { AddressDisplay, truncateAddress } from "@/components/shared/address"
import { EmptyState } from "@/components/shared/empty-state"
import { TimeAgo } from "@/components/shared/time"
import { TokenAmount } from "@/components/shared/token-amount"
import { WalletButton } from "@/components/wallet/wallet-button"
import { useTx } from "@/hooks/use-tx"
import { useHydrated } from "@/hooks/use-hydrated"
import { formatAmount, parseAmount } from "@/lib/amount"
import { EXPLORER_AVAILABLE, explorerTxUrl } from "@/lib/chain"
import { cn } from "@/lib/utils"
import {
  ECONOMICS,
  formatPrice,
  getAmountOut,
  QUOTE_SYMBOL,
} from "../lib"
import type { CharacterDetail, TradeRow } from "../types"
import type { useMarketState } from "../hooks"
import { useLaunchEconomics } from "../economics"
import { EconomicsSummary } from "./economics"
import { GetTestUsdButton, KV, Panel } from "./common"

const SLIPPAGES = [50, 100, 300, 500] as const

export function TradeBox({
  token,
  symbol,
  market,
  onTraded,
}: {
  token: Address
  symbol: string
  market: ReturnType<typeof useMarketState>
  onTraded: () => Promise<void>
}) {
  const { address, isConnected } = useWalletAccount()
  const tx = useTx()
  const [side, setSide] = useState<"buy" | "sell">("buy")
  const [amount, setAmount] = useState("")
  const [slippageBps, setSlippageBps] = useState<number>(100)
  const [phase, setPhase] = useState<"idle" | "approve" | "swap">("idle")

  const wei = parseAmount(amount)
  const rQ = market.reserveQuote ?? 0n
  const rT = market.reserveToken ?? 0n
  const buyTax = BigInt(market.buyTaxBps ?? ECONOMICS.buyTaxBps)
  const sellTax = BigInt(market.sellTaxBps ?? ECONOMICS.sellTaxBps)
  const balanceIn = side === "buy" ? market.usdBalance : market.tokenBalance
  const allowance = side === "buy" ? market.usdAllowance : market.tokenAllowance
  const inSym = side === "buy" ? QUOTE_SYMBOL : `$${symbol}`
  const outSym = side === "buy" ? `$${symbol}` : QUOTE_SYMBOL

  let out = 0n
  let impactPct = 0
  if (wei && wei > 0n && rQ > 0n && rT > 0n) {
    if (side === "buy") {
      const gross = getAmountOut(wei, rQ, rT)
      out = (gross * (10_000n - buyTax)) / 10_000n
      const spotOut = (wei * rT) / rQ
      impactPct =
        spotOut > 0n ? Number(((spotOut - gross) * 10_000n) / spotOut) / 100 : 0
    } else {
      const net = (wei * (10_000n - sellTax)) / 10_000n
      out = getAmountOut(net, rT, rQ)
      const spotOut = (net * rQ) / rT
      impactPct =
        spotOut > 0n ? Number(((spotOut - out) * 10_000n) / spotOut) / 100 : 0
    }
  }
  const minOut = (out * BigInt(10_000 - slippageBps)) / 10_000n
  const insufficient =
    wei !== null && balanceIn !== undefined && wei > balanceIn
  const needsApproval = wei !== null && wei > 0n && (allowance ?? 0n) < wei
  const busy = phase !== "idle"

  async function swap() {
    if (!address || !wei || wei <= 0n || out <= 0n) return
    const tokenIn = side === "buy" ? flapAddresses.usd : token
    const tokenOut = side === "buy" ? token : flapAddresses.usd
    if (needsApproval) {
      setPhase("approve")
      const ok = await tx.send(
        {
          address: tokenIn,
          abi: erc20Abi,
          functionName: "approve",
          args: [flapAddresses.dexRouter, wei],
        },
        { pending: `Approving ${inSym}…`, success: `${inSym} approved` }
      )
      await market.refetch()
      if (!ok) {
        setPhase("idle")
        return
      }
    }
    setPhase("swap")
    const rcpt = await tx.send(
      {
        address: flapAddresses.dexRouter,
        abi: uniswapV2RouterAbi,
        functionName: "swapExactTokensForTokensSupportingFeeOnTransferTokens",
        args: [
          wei,
          minOut,
          [tokenIn, tokenOut],
          address,
          BigInt(Math.floor(Date.now() / 1000) + 20 * 60),
        ],
      },
      {
        pending: side === "buy" ? `Buying $${symbol}…` : `Selling $${symbol}…`,
        success:
          side === "buy"
            ? `Bought ~${formatAmount(out)} $${symbol}`
            : `Sold for ~${formatAmount(out)} USD`,
        errors: {
          PancakeRouter_INSUFFICIENT_OUTPUT_AMOUNT:
            "Price moved past your slippage limit",
        },
      }
    )
    setPhase("idle")
    if (rcpt) {
      setAmount("")
      await market.refetch()
      await onTraded()
    }
  }

  return (
    <Panel
      title="Trade"
      action={
        <Popover>
          <PopoverTrigger asChild>
            <Button variant="ghost" size="xs" aria-label="Slippage settings">
              <SettingsIcon data-icon="inline-start" />
              <span className="font-mono">
                {(slippageBps / 100).toFixed(1)}%
              </span>
            </Button>
          </PopoverTrigger>
          <PopoverContent align="end" className="flex w-60 flex-col gap-2">
            <span className="text-sm font-medium">Max slippage</span>
            <ToggleGroup
              type="single"
              variant="outline"
              size="sm"
              value={String(slippageBps)}
              onValueChange={(v) => v && setSlippageBps(Number(v))}
            >
              {SLIPPAGES.map((s) => (
                <ToggleGroupItem
                  key={s}
                  value={String(s)}
                  className="font-mono"
                >
                  {(s / 100).toFixed(1)}%
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
            <span className="text-xs text-muted-foreground">
              The swap reverts if you would receive less than the minimum.
            </span>
          </PopoverContent>
        </Popover>
      }
    >
      <ToggleGroup
        type="single"
        variant="outline"
        className="w-full"
        value={side}
        onValueChange={(v) => {
          if (v) {
            setSide(v as "buy" | "sell")
            setAmount("")
          }
        }}
      >
        <ToggleGroupItem value="buy" className="flex-1">
          Buy
        </ToggleGroupItem>
        <ToggleGroupItem value="sell" className="flex-1">
          Sell
        </ToggleGroupItem>
      </ToggleGroup>

      <div className="flex flex-col gap-1.5">
        <div className="flex items-baseline justify-between text-xs text-muted-foreground">
          <span>You pay</span>
          <span>
            Balance{" "}
            <TokenAmount
              value={balanceIn ?? null}
              maxFractionDigits={2}
              className="text-foreground"
            />
          </span>
        </div>
        <InputGroup>
          <InputGroupInput
            inputMode="decimal"
            placeholder="0.00"
            className="font-mono"
            aria-label={`Amount in ${inSym}`}
            value={amount}
            disabled={busy}
            onChange={(e) => setAmount(e.target.value)}
          />
          <InputGroupAddon align="inline-end">
            <InputGroupText className="font-mono">{inSym}</InputGroupText>
            <InputGroupButton
              size="xs"
              variant="secondary"
              disabled={busy || !balanceIn}
              onClick={() =>
                balanceIn !== undefined &&
                setAmount(
                  formatAmount(balanceIn, {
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
        <div className="flex justify-center text-muted-foreground">
          <ArrowDownIcon className="size-4" />
        </div>
        <div className="flex items-baseline justify-between rounded-md border bg-muted/40 px-3 py-2">
          <span className="text-xs text-muted-foreground">
            You receive about
          </span>
          <span className="tabular truncate font-mono text-sm">
            {out > 0n ? formatAmount(out) : "0"}{" "}
            <span className="text-muted-foreground">{outSym}</span>
          </span>
        </div>
      </div>

      <div className="flex flex-col gap-1.5">
        <KV
          k={side === "buy" ? "Buy tax" : "Sell tax"}
          v={
            <span className="font-mono">
              {(Number(side === "buy" ? buyTax : sellTax) / 100).toFixed(0)}%
            </span>
          }
        />
        <KV
          k="Price impact"
          v={
            <span
              className={cn("font-mono", impactPct > 5 && "text-destructive")}
            >
              {out > 0n ? `${impactPct.toFixed(2)}%` : "—"}
            </span>
          }
        />
        <KV
          k="Minimum received"
          v={
            <span className="font-mono">
              {out > 0n ? formatAmount(minOut) : "—"}{" "}
              <span className="text-muted-foreground">{outSym}</span>
            </span>
          }
        />
      </div>

      {!isConnected ? (
        <WalletButton />
      ) : (
        <Button
          size="lg"
          disabled={busy || !wei || wei <= 0n || out <= 0n || insufficient}
          onClick={() => void swap()}
        >
          {busy ? (
            <>
              <Spinner data-icon="inline-start" />
              {phase === "approve" ? `Approving ${inSym}…` : "Swapping…"}
            </>
          ) : insufficient ? (
            `Not enough ${inSym}`
          ) : needsApproval ? (
            `Approve and ${side}`
          ) : side === "buy" ? (
            `Buy $${symbol}`
          ) : (
            `Sell $${symbol}`
          )}
        </Button>
      )}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t pt-3">
        <span className="text-xs text-muted-foreground">
          PancakeSwap V2 pool, routed through the router.
        </span>
        {side === "buy" ? <GetTestUsdButton onMinted={market.refetch} /> : null}
      </div>
    </Panel>
  )
}

export function ClaimCard({
  launcher,
  symbol,
  claimable,
  claimed,
  entitlement,
  onClaimed,
}: {
  launcher: Address
  symbol: string
  claimable: bigint
  claimed: bigint
  entitlement: bigint
  onClaimed: () => Promise<void>
}) {
  const tx = useTx()
  if (entitlement <= 0n) return null
  return (
    <Panel title="Backer tokens">
      <KV
        k="Your allocation"
        v={<TokenAmount value={entitlement} symbol={`$${symbol}`} maxFractionDigits={2} />}
      />
      <KV
        k="Claimed"
        v={<TokenAmount value={claimed} symbol={`$${symbol}`} maxFractionDigits={2} />}
      />
      {claimable > 0n ? (
        <Button
          size="lg"
          disabled={tx.isPending}
          onClick={() =>
            void tx.send(
              {
                address: launcher,
                abi: characterLauncherAbi,
                functionName: "claim",
              },
              {
                pending: "Claiming…",
                success: `Claimed ${formatAmount(claimable)} $${symbol}`,
                errors: { NothingToClaim: "Nothing left to claim" },
                onSuccess: onClaimed,
              }
            )
          }
        >
          {tx.isPending ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <GiftIcon data-icon="inline-start" />
          )}
          Claim {formatAmount(claimable)} ${symbol}
        </Button>
      ) : (
        <p className="text-xs text-muted-foreground">
          All your backer tokens are claimed.
        </p>
      )}
    </Panel>
  )
}

export function TradesList({
  trades,
  symbol,
  me,
  loading,
}: {
  trades: Array<TradeRow> | undefined
  symbol: string
  me?: string
  loading?: boolean
}) {
  const hydrated = useHydrated()
  if (loading) return <Skeleton className="h-40 w-full" />
  if (!trades?.length) {
    return (
      <EmptyState
        icon={ArrowLeftRightIcon}
        title="No trades yet"
        description="Buys and sells on the pool show up here once indexed."
      />
    )
  }
  return (
    <div className="overflow-hidden rounded-lg border bg-card">
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead className="w-16">Side</TableHead>
            <TableHead className="text-right" title="Tokens the trader received (buys, after tax) or spent (sells, incl. tax)">${symbol}</TableHead>
            <TableHead className="text-right">USD</TableHead>
            <TableHead className="hidden text-right sm:table-cell">
              Price
            </TableHead>
            <TableHead className="hidden md:table-cell">Trader</TableHead>
            <TableHead className="text-right">Age</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {trades.map((t) => (
            <TableRow key={`${t.txHash}-${t.logIndex}`}>
              <TableCell>
                <Badge variant={t.side === "buy" ? "success" : "muted"}>
                  {t.side}
                </Badge>
              </TableCell>
              <TableCell className="tabular text-right font-mono">
                {formatAmount(t.tokenAmount)}
              </TableCell>
              <TableCell className="tabular text-right font-mono">
                {formatAmount(t.quoteAmount, { maxFractionDigits: 2 })}
              </TableCell>
              <TableCell className="tabular hidden text-right font-mono text-muted-foreground sm:table-cell">
                {formatPrice(t.priceE18)}
              </TableCell>
              <TableCell className="hidden font-mono text-xs md:table-cell">
                {hydrated && me && me.toLowerCase() === t.trader
                  ? "You"
                  : truncateAddress(t.trader)}
              </TableCell>
              <TableCell className="text-right font-mono text-xs text-muted-foreground">
                {EXPLORER_AVAILABLE ? (
                  <a
                    href={explorerTxUrl(t.txHash)}
                    target="_blank"
                    rel="noreferrer"
                    className="hover:text-foreground"
                  >
                    <TimeAgo at={t.timestamp} />
                  </a>
                ) : (
                  <TimeAgo at={t.timestamp} />
                )}
              </TableCell>
            </TableRow>
          ))}
        </TableBody>
      </Table>
    </div>
  )
}

export function TokenFacts({
  character,
  token,
  pool,
  vault,
  buyTaxBps,
  sellTaxBps,
  className,
}: {
  className?: string
  character: CharacterDetail
  token?: string | null
  pool?: string | null
  vault?: string | null
  buyTaxBps?: number
  sellTaxBps?: number
}) {
  const econ = useLaunchEconomics()
  const rows: Array<[string, React.ReactNode]> = [
    ["Token", token ? <AddressDisplay address={token} avatar={false} /> : "—"],
    ["Pool", pool ? <AddressDisplay address={pool} avatar={false} /> : "—"],
    [
      "Mission Vault",
      vault ? <AddressDisplay address={vault} avatar={false} /> : "—",
    ],
    [
      "Launcher",
      <AddressDisplay key="l" address={character.launcher} avatar={false} />,
    ],
    ["Creator", <AddressDisplay key="c" address={character.creator} />],
    [
      "Tax",
      <span key="t" className="font-mono">
        {((buyTaxBps ?? ECONOMICS.buyTaxBps) / 100).toFixed(0)}% buy ·{" "}
        {((sellTaxBps ?? ECONOMICS.sellTaxBps) / 100).toFixed(0)}% sell
      </span>,
    ],
  ]
  rows.unshift([
    "Asset",
    <span key="a" title="The token represents a character IP, a real-world asset. Its name, description and reference images are fixed in a manifest whose hash the launcher committed on-chain.">
      Character IP <span className="font-mono text-xs text-muted-foreground">RWA</span>
    </span>,
  ])
  const licence = licenceById(character.rightsLicence)
  rows.splice(1, 0, [
    "Rights",
    licence ? (
      <span key="r" title={`Declared by the creator in the IP manifest, committed on-chain at launch. ${licence.text}`}>
        {licence.label}{" "}
        <span className="font-mono text-xs text-muted-foreground">creator-attested</span>
      </span>
    ) : (
      <span key="r" className="text-muted-foreground" title="This character was launched before rights declarations were part of the manifest.">
        not declared
      </span>
    ),
  ])
  return (
    <Panel title="Token facts" className={className}>
      <dl className="flex flex-col divide-y text-sm">
        {rows.map(([k, v]) => (
          <div
            key={k}
            className="flex items-center justify-between gap-3 py-2 first:pt-0"
          >
            <dt className="shrink-0 text-muted-foreground">{k}</dt>
            <dd className="min-w-0 truncate text-right">{v}</dd>
          </div>
        ))}
        {character.meta ? (
          <div className="flex items-center justify-between gap-3 py-2">
            <dt className="shrink-0 text-muted-foreground">Flap metadata</dt>
            <dd className="min-w-0 truncate">
              <a
                href={`https://flap.mypinata.cloud/ipfs/${character.meta}`}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
              >
                {character.meta.slice(0, 12)}…
                <ExternalLinkIcon className="size-3" />
              </a>
            </dd>
          </div>
        ) : null}
        {character.manifestUri ? (
          <div className="flex items-center justify-between gap-3 py-2 last:pb-0">
            <dt className="shrink-0 text-muted-foreground">IP manifest</dt>
            <dd className="min-w-0 truncate">
              <a
                href={character.manifestUri}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1 font-mono text-xs text-primary hover:underline"
              >
                {character.manifestHash?.slice(0, 12)}…
                <ExternalLinkIcon className="size-3" />
              </a>
            </dd>
          </div>
        ) : null}
      </dl>
      <div className="border-t pt-4">
        <EconomicsSummary economics={econ} compact />
      </div>
    </Panel>
  )
}

export function StudioCta({
  launcher,
  name,
  live,
  className,
}: {
  launcher: string
  name: string
  live: boolean
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex flex-col gap-3 rounded-lg border bg-card p-4",
        className
      )}
    >
      <div className="flex flex-col gap-1">
        <h2 className="text-sm font-medium">Create with {name}</h2>
        <p className="text-sm text-muted-foreground">
          Generate images and video from this character&apos;s reference
          variants, paid from its on-chain studio budget (part of the raise
          plus a share of every trade).
          {live ? "" : " Opens to everyone; you do not need to be a backer."}
        </p>
      </div>
      <Button asChild>
        <Link to="/studio" search={{ character: launcher }}>
          <SparklesIcon data-icon="inline-start" />
          Open the studio
        </Link>
      </Button>
    </div>
  )
}
