// Owner: agent C. Character page overview: header figures, variants, funding / live panels.
// Chain reads decide the state (funding / live / refunding); the indexer feeds lists + chart.
import { licenceById } from "../rights"
import { useHydrated } from "@/hooks/use-hydrated"
import { useEffect, useRef, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import { getAddress, type Address } from "viem"
import { LineChartIcon, PartyPopperIcon, XIcon } from "lucide-react"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { EmptyState } from "@/components/shared/empty-state"
import { MediaThumb } from "@/components/shared/media-card"
import { StatTile } from "@/components/shared/stat-tile"
import { TokenAmount } from "@/components/shared/token-amount"
import { cn } from "@/lib/utils"
import { characterActivityQuery } from "../functions"
import {
  useAfterTx,
  useBackerState,
  useLauncherInfo,
  useMarketState,
  type ChainStatus,
} from "../hooks"
import { formatPrice, marketCap, QUOTE_SYMBOL } from "../lib"
import type { CharacterDetail, CharacterStatus } from "../types"
import {
  BackersList,
  FundingProgress,
  PledgeBox,
  RefundCard,
  YourPledge,
} from "./funding"
import {
  ClaimCard,
  StudioCta,
  TokenFacts,
  TradeBox,
  TradesList,
} from "./market"
import { Panel } from "./common"
import { LaunchEconomicsPanel, PlannedRaisePanel } from "./launch-economics"
import { PriceChart } from "./price-chart"

export function toCharacterStatus(
  s: ChainStatus | undefined,
  fallback: CharacterStatus
) {
  if (!s) return fallback
  return s === "refunding" ? "failed" : s
}

/** Chain-backed state shared by the header and the overview. */
export function useCharacterState(character: CharacterDetail) {
  const launcher = getAddress(character.launcher)
  const chain = useLauncherInfo(launcher)
  const status = toCharacterStatus(chain.status, character.status)
  const token = (chain.token ?? character.tokenAddress ?? undefined) as
    Address | undefined
  const pool = (chain.pool ?? character.poolAddress ?? undefined) as
    Address | undefined
  const vault = (chain.vault ?? character.vaultAddress ?? undefined) as
    Address | undefined
  const market = useMarketState(status === "launched" ? token : undefined, pool)
  const raised = chain.info?.raised ?? BigInt(character.raised)
  const target = chain.info?.targetRaise ?? BigInt(character.target)
  const backers = chain.info
    ? Number(chain.info.backerCount)
    : character.backerCount
  const deadline = chain.info
    ? Number(chain.info.deadline)
    : character.deadline
      ? Math.floor(new Date(character.deadline).getTime() / 1000)
      : 0
  const priceE18 =
    market.priceE18 ??
    (character.priceE18 !== null ? BigInt(character.priceE18) : undefined)
  return {
    launcher,
    chain,
    status,
    token,
    pool,
    vault,
    market,
    raised,
    target,
    backers,
    deadline,
    priceE18,
  }
}

export function HeaderFigures({
  state,
}: {
  state: ReturnType<typeof useCharacterState>
}) {
  const loading = state.chain.isLoading
  if (state.status === "launched") {
    return (
      <div className="grid grid-cols-3 gap-6 sm:w-96">
        <StatTile
          label="Price"
          value={
            state.priceE18 !== undefined ? formatPrice(state.priceE18) : "—"
          }
          hint={QUOTE_SYMBOL}
          loading={loading}
        />
        <StatTile
          label="Market cap"
          value={
            <TokenAmount
              value={marketCap(state.priceE18) ?? null}
              maxFractionDigits={0}
            />
          }
          hint={QUOTE_SYMBOL}
          loading={loading}
        />
        <StatTile
          label="Liquidity"
          value={
            <TokenAmount
              maxFractionDigits={0}
              value={
                state.market.reserveQuote !== undefined
                  ? state.market.reserveQuote * 2n
                  : null
              }
            />
          }
          hint={`${QUOTE_SYMBOL}, both sides`}
          loading={loading}
        />
      </div>
    )
  }
  return (
    <div className="grid grid-cols-3 gap-6 sm:w-96">
      <StatTile
        label="Raised"
        value={<TokenAmount value={state.raised} />}
        hint={QUOTE_SYMBOL}
        loading={loading}
      />
      <StatTile
        label="Target"
        value={<TokenAmount value={state.target} />}
        hint={QUOTE_SYMBOL}
        loading={loading}
      />
      <StatTile
        label="Backers"
        value={state.backers.toLocaleString("en-US")}
        loading={loading}
      />
    </div>
  )
}

export function CharacterOverview({
  character,
  state,
}: {
  character: CharacterDetail
  state: ReturnType<typeof useCharacterState>
}) {
  const { launcher, status } = state
  const backer = useBackerState(launcher)
  const afterTx = useAfterTx(launcher)
  const [interval, setIntervalSize] = useState<60 | 900 | 3600>(60)
  const activity = useQuery(characterActivityQuery(launcher, interval))
  const [justLaunched, setJustLaunched] = useState(false)

  // Flip to live while the page is open (our own pledge or someone else's).
  const prev = useRef(status)
  useEffect(() => {
    if (prev.current === "funding" && status === "launched") {
      setJustLaunched(true)
      void afterTx()
    }
    prev.current = status
  }, [status, afterTx])

  const refresh = async () => {
    await Promise.all([
      backer.refetch(),
      state.chain.refetch(),
      state.market.refetch(),
    ])
    await afterTx()
  }

  // The wallet is only known in the browser: keep "You" labels out of the first render.
  const hydrated = useHydrated()
  const me = hydrated ? backer.address : undefined

  const gallery = <VariantsGallery character={character} />
  const licence = licenceById(character.rightsLicence)
  const about = (
    <Panel title="About">
      <p className="text-sm leading-relaxed whitespace-pre-line text-muted-foreground">
        {character.description || "No description."}
      </p>
      <div className="mt-4 flex flex-col gap-1 border-t pt-3 text-xs">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span className="text-muted-foreground">Asset</span>
          <span>Character IP</span>
          <span className="font-mono text-muted-foreground">RWA</span>
          <span className="text-muted-foreground">· Rights</span>
          <span>{licence ? licence.label : "not declared"}</span>
          {licence ? (
            <span className="font-mono text-muted-foreground">
              creator-attested
            </span>
          ) : null}
        </div>
        <p className="text-muted-foreground">
          {licence
            ? `${licence.text} Declared by the creator in the IP manifest, whose hash the launch transaction committed on-chain.`
            : "This character was launched before rights declarations were part of the manifest."}
        </p>
      </div>
    </Panel>
  )

  if (status === "launched") {
    return (
      <div className="flex flex-col gap-6">
        {justLaunched ? (
          <Alert className="border-success/30 bg-success/5">
            <PartyPopperIcon />
            <AlertTitle>${character.symbol} is live</AlertTitle>
            <AlertDescription>
              The target was reached and the token launched in the same
              transaction. The raise was split on-chain (liquidity, studio and
              mission budgets, creator, protocol; see Economics below) and
              backers can claim their tokens now.
            </AlertDescription>
            <Button
              size="icon-xs"
              variant="ghost"
              className="absolute top-2 right-2"
              aria-label="Dismiss"
              onClick={() => setJustLaunched(false)}
            >
              <XIcon />
            </Button>
          </Alert>
        ) : null}
        <div className={LAYOUT}>
          <div className={MAIN_COL}>
            <Panel
              className="order-1"
              title="Price"
              action={
                <ToggleGroup
                  type="single"
                  size="sm"
                  variant="outline"
                  value={String(interval)}
                  onValueChange={(v) =>
                    v && setIntervalSize(Number(v) as 60 | 900 | 3600)
                  }
                >
                  <ToggleGroupItem value="60" className="font-mono text-xs">
                    1m
                  </ToggleGroupItem>
                  <ToggleGroupItem value="900" className="font-mono text-xs">
                    15m
                  </ToggleGroupItem>
                  <ToggleGroupItem value="3600" className="font-mono text-xs">
                    1h
                  </ToggleGroupItem>
                </ToggleGroup>
              }
            >
              {activity.isLoading ? (
                <Skeleton className="h-60 w-full" />
              ) : activity.isError ? (
                <p className="text-sm text-destructive">
                  Could not load price history.
                </p>
              ) : activity.data?.candles.length ||
                state.priceE18 !== undefined ? (
                <PriceChart
                  candles={activity.data?.candles ?? []}
                  livePriceE18={state.market.priceE18}
                />
              ) : (
                <EmptyState icon={LineChartIcon} title="No price history yet" />
              )}
            </Panel>
            <section className="order-3 flex flex-col gap-3">
              <h2 className="text-sm font-medium">Recent trades</h2>
              <TradesList
                trades={activity.data?.trades}
                symbol={character.symbol}
                me={me}
                loading={activity.isLoading}
              />
            </section>
            <LaunchEconomicsPanel
              className="order-3"
              character={character}
              launcher={launcher}
              vault={state.vault}
              taxProcessor={state.market.taxProcessor}
            />
            <div className="order-4 grid items-start gap-6 md:grid-cols-2">
              {gallery}
              {about}
            </div>
            <section className="order-5 flex flex-col gap-3">
              <h2 className="text-sm font-medium">Backers</h2>
              <BackersList
                backers={activity.data?.backers}
                target={state.target}
                symbol={character.symbol}
                me={me}
                loading={activity.isLoading}
              />
            </section>
          </div>
          <aside className={SIDE_COL}>
            <div className="order-2 flex flex-col gap-6">
              {state.token ? (
                <TradeBox
                  token={state.token}
                  symbol={character.symbol}
                  market={state.market}
                  onTraded={afterTx}
                />
              ) : null}
              <ClaimCard
                launcher={launcher}
                symbol={character.symbol}
                claimable={backer.claimable ?? 0n}
                claimed={backer.claimed ?? 0n}
                entitlement={backer.entitlement ?? 0n}
                onClaimed={refresh}
              />
            </div>
            <StudioCta
              className="order-6"
              launcher={character.launcher}
              name={character.name}
              live
            />
            <TokenFacts
              className="order-7"
              character={character}
              token={state.token}
              pool={state.pool}
              vault={state.vault}
              buyTaxBps={state.market.buyTaxBps}
              sellTaxBps={state.market.sellTaxBps}
            />
          </aside>
        </div>
      </div>
    )
  }

  const remaining =
    state.target > state.raised ? state.target - state.raised : 0n
  return (
    <div className={LAYOUT}>
      <div className={MAIN_COL}>
        <div className="order-2 grid items-start gap-6 md:grid-cols-2">
          {gallery}
          {about}
        </div>
        {status === "funding" ? (
          <PlannedRaisePanel
            className="order-2"
            launcher={launcher}
            target={state.target}
          />
        ) : null}
        <section className="order-3 flex flex-col gap-3">
          <h2 className="text-sm font-medium">Backers</h2>
          <BackersList
            backers={activity.data?.backers}
            target={state.target}
            symbol={character.symbol}
            me={me}
            loading={activity.isLoading}
          />
        </section>
      </div>
      <aside className={SIDE_COL}>
        <div className="order-1 flex flex-col gap-6">
          <FundingProgress
            raised={state.raised}
            target={state.target}
            backers={state.backers}
            deadline={state.deadline}
            status={status === "failed" ? "refunding" : "funding"}
          />
          {status === "failed" ? (
            <RefundCard
              launcher={launcher}
              contribution={backer.contribution ?? 0n}
              onRefunded={refresh}
            />
          ) : (
            <>
              <PledgeBox
                launcher={launcher}
                symbol={character.symbol}
                target={state.target}
                remaining={remaining}
                backer={backer}
                onPledged={refresh}
                onLaunched={() => setJustLaunched(true)}
              />
              <YourPledge
                symbol={character.symbol}
                target={state.target}
                contribution={backer.contribution ?? 0n}
              />
            </>
          )}
        </div>
        <StudioCta
          className="order-4"
          launcher={character.launcher}
          name={character.name}
          live={false}
        />
      </aside>
    </div>
  )
}

// Mobile: one column ordered by `order-*` (actions right after the chart / progress);
// desktop: two columns. The column wrappers are `display: contents` below lg.
const LAYOUT =
  "flex flex-col gap-6 lg:grid lg:grid-cols-[minmax(0,1fr)_22rem] lg:items-start"
const MAIN_COL = "contents lg:flex lg:min-w-0 lg:flex-col lg:gap-6"
const SIDE_COL = "contents lg:flex lg:flex-col lg:gap-6"

function VariantsGallery({ character }: { character: CharacterDetail }) {
  const [sel, setSel] = useState(0)
  const variants = character.variants
  if (!variants.length) {
    return (
      <Panel title="Variants">
        <MediaThumb
          seed={character.launcher}
          label={character.symbol.slice(0, 2)}
          className="aspect-square w-full rounded-md"
        />
        <p className="text-xs text-muted-foreground">
          The manifest has not been loaded yet.
        </p>
      </Panel>
    )
  }
  const current = variants[Math.min(sel, variants.length - 1)]
  return (
    <Panel
      title="Variants"
      action={
        <span className="font-mono text-xs text-muted-foreground">
          {variants.length}
        </span>
      }
    >
      <div className="flex flex-col gap-3">
        <MediaThumb
          src={current.url}
          seed={`${character.launcher}-${current.id}`}
          className="aspect-square w-full rounded-md"
        />
        <div className="flex items-baseline justify-between gap-2">
          <span className="text-sm">{current.label}</span>
          {current.isCover ? (
            <span className="text-xs text-muted-foreground">cover</span>
          ) : null}
        </div>
        {variants.length > 1 ? (
          <div className="grid grid-cols-6 gap-1.5">
            {variants.map((v, i) => (
              <button
                key={v.id}
                type="button"
                aria-label={`Show ${v.label}`}
                onClick={() => setSel(i)}
                className={cn(
                  "rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring",
                  i === sel
                    ? "ring-2 ring-primary"
                    : "opacity-80 hover:opacity-100"
                )}
              >
                <MediaThumb
                  src={v.url}
                  seed={`${character.launcher}-${v.id}`}
                  className="aspect-square w-full rounded-md"
                />
              </button>
            ))}
          </div>
        ) : null}
      </div>
    </Panel>
  )
}
