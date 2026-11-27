// Owner: agent C. Character economics panels: the raise split (planned before launch, executed after) and
// the live Mission Vault buckets the raise and the tax feed.
import { useQueryClient } from "@tanstack/react-query"
import { CoinsIcon } from "lucide-react"
import type { Address } from "viem"
import { useReadContract } from "wagmi"
import { characterLauncherAbi, flapTaxProcessorAbi } from "@/contracts"
import { StatTile } from "@/components/shared/stat-tile"
import { TokenAmount } from "@/components/shared/token-amount"
import { TxButton } from "@/components/shared/tx-button"
import { useVaultBudget } from "@/features/missions/components/vault-budget"
import { pct, revenueSplitBps, useLaunchEconomics, type RaiseSplit } from "../economics"
import { QUOTE_SYMBOL } from "../lib"
import type { CharacterDetail } from "../types"
import { Panel } from "./common"
import { BackerPriceNote, RaiseBreakdown } from "./economics"

/** launcher.raiseSplit(): the exact split of the target (the same function the launch tx executes). */
export function useChainRaiseSplit(launcher: Address) {
  const q = useReadContract({
    address: launcher,
    abi: characterLauncherAbi,
    functionName: "raiseSplit",
    query: { staleTime: 60_000 },
  })
  const d = q.data
  const split: RaiseSplit | null = d
    ? { pool: d[0], studio: d[1], missions: d[2], creator: d[3], protocol: d[4] }
    : null
  return { ...q, split }
}

function fromWireSplit(s: CharacterDetail["raiseSplit"]): RaiseSplit | null {
  if (!s) return null
  return {
    pool: BigInt(s.pool),
    studio: BigInt(s.studio),
    missions: BigInt(s.missions),
    creator: BigInt(s.creator),
    protocol: BigInt(s.protocol),
  }
}

/** Before launch: where the target will go (chain view), and the backer price. */
export function PlannedRaisePanel({
  launcher,
  target,
  className,
}: {
  launcher: Address
  target: bigint
  className?: string
}) {
  const econ = useLaunchEconomics()
  const chain = useChainRaiseSplit(launcher)
  return (
    <Panel title="Where the raise goes" className={className}>
      <p className="text-sm text-muted-foreground">
        Fixed in the launcher contract. The pledge that completes the target
        executes this split in the launch transaction.
      </p>
      <RaiseBreakdown target={target} split={chain.split} economics={econ} />
      <BackerPriceNote
        target={target}
        poolQuote={chain.split?.pool}
        economics={econ}
        className="border-t pt-3"
      />
    </Panel>
  )
}

/** After launch: the executed RaiseDistributed amounts and the live vault buckets. */
export function LaunchEconomicsPanel({
  character,
  launcher,
  vault,
  taxProcessor,
  className,
}: {
  character: CharacterDetail
  launcher: Address
  vault: Address | undefined
  taxProcessor: Address | undefined
  className?: string
}) {
  const qc = useQueryClient()
  const econ = useLaunchEconomics()
  const indexed = fromWireSplit(character.raiseSplit)
  const chain = useChainRaiseSplit(launcher)
  const split = indexed ?? chain.split
  const b = useVaultBudget(vault, taxProcessor)
  const rev =
    b.protocolRevenueBps !== undefined
      ? revenueSplitBps(b.protocolRevenueBps)
      : null
  const missionBudget =
    b.freeQuote !== undefined && b.reservedQuote !== undefined
      ? b.freeQuote + b.reservedQuote
      : undefined
  return (
    <Panel
      title="Economics"
      className={className}
      action={
        <span className="text-xs text-muted-foreground">
          {indexed ? "RaiseDistributed (indexed)" : "launcher.raiseSplit()"}
        </span>
      }
    >
      <div className="flex flex-col gap-2">
        <h3 className="text-sm">Raise, distributed at launch</h3>
        <RaiseBreakdown
          target={BigInt(character.target)}
          split={split}
          economics={econ}
          compact
        />
      </div>

      <div className="flex flex-col gap-3 border-t pt-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm">Mission Vault, live</h3>
          {taxProcessor ? (
            <div className="flex items-center gap-3">
              <span className="text-xs text-muted-foreground">
                Uncollected tax{" "}
                <TokenAmount
                  value={b.taxPending ?? null}
                  maxFractionDigits={2}
                  symbol={QUOTE_SYMBOL}
                  className="text-foreground"
                />
              </span>
              <TxButton
                size="xs"
                variant="outline"
                tx={() => ({
                  address: taxProcessor,
                  abi: flapTaxProcessorAbi,
                  functionName: "dispatch",
                  args: [] as const,
                })}
                options={{
                  pending: "Collecting tax…",
                  success: "Tax collected into the vault",
                  onSuccess: async () => {
                    await b.refetch()
                    await qc.invalidateQueries({ queryKey: ["missions"] })
                  },
                }}
              >
                <CoinsIcon data-icon="inline-start" />
                Collect tax
              </TxButton>
            </div>
          ) : null}
        </div>
        {b.isError ? (
          <p className="text-sm text-destructive">
            Could not read the vault from the chain.
          </p>
        ) : (
          <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
            <StatTile
              label="Mission budget"
              loading={b.isLoading}
              value={<Usd v={missionBudget} />}
              hint={
                <>
                  <Usd v={b.reservedQuote} plain /> reserved
                </>
              }
            />
            <StatTile
              label="Studio budget"
              loading={b.isLoading}
              value={<Usd v={b.studioBudget} />}
              hint={
                <>
                  <Usd v={b.studioDrawn} plain /> spent
                </>
              }
            />
            <StatTile
              label="Creator"
              loading={b.isLoading}
              value={<Usd v={b.creatorClaimable} />}
              hint={
                <>
                  claimable · <Usd v={b.creatorPaid} plain /> paid
                </>
              }
            />
            <StatTile
              label="Protocol"
              loading={b.isLoading}
              value={<Usd v={b.protocolClaimable} />}
              hint={
                <>
                  claimable · <Usd v={b.protocolPaid} plain /> paid
                </>
              }
            />
          </div>
        )}
        <p className="text-xs text-muted-foreground">
          Tax received{" "}
          <Usd v={b.totalRevenue} plain />
          {b.pendingRevenue && b.pendingRevenue > 0n ? (
            <>
              {" "}
              (+<Usd v={b.pendingRevenue} plain /> collected, booked on the
              next vault call)
            </>
          ) : null}
          .{" "}
          {rev
            ? `Each collected amount splits creator ${pct(rev.creator)} · studio ${pct(rev.studio)}${rev.protocol > 0n ? ` · protocol ${pct(rev.protocol)}` : ""} · missions ${pct(rev.missions)}.`
            : null}
        </p>
      </div>
    </Panel>
  )
}

function Usd({ v, plain }: { v: bigint | undefined; plain?: boolean }) {
  return (
    <TokenAmount
      value={v ?? null}
      maxFractionDigits={2}
      symbol={plain ? undefined : QUOTE_SYMBOL}
      className={plain ? "text-foreground" : undefined}
    />
  )
}
