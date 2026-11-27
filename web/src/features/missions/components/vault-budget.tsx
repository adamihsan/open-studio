// Owner: agent E. Live Mission Vault budget (chain reads) + "Collect tax" (TaxProcessor.dispatch()).
import { useQueryClient } from "@tanstack/react-query"
import { CoinsIcon, InfoIcon } from "lucide-react"
import type { Address } from "viem"
import { useReadContract, useReadContracts } from "wagmi"
import { flapTaxProcessorAbi, missionVaultAbi } from "@/contracts"
import { StatTile } from "@/components/shared/stat-tile"
import { TokenAmount } from "@/components/shared/token-amount"
import { TxButton } from "@/components/shared/tx-button"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import { pct, revenueSplitBps } from "@/features/characters/economics"
import { QUOTE_SYMBOL } from "../lib"

const VAULT_VIEWS = [
  "budgets",
  "maxMissionTokenReward",
  "pendingRevenue",
  "totalRevenue",
  "studioBudget",
  "studioFunded",
  "studioDrawn",
  "creatorClaimable",
  "creatorPaid",
  "protocolClaimable",
  "protocolPaid",
  "protocolRevenueBps",
  "totalFunded",
] as const

/**
 * Live Mission Vault buckets (chain reads). The views include pending, not yet recognized revenue, so they
 * move as soon as tax is collected (TaxProcessor.dispatch()), before the next vault call books it.
 */
export function useVaultBudget(vault: Address | undefined, taxProcessor?: Address | null) {
  const q = useReadContracts({
    allowFailure: true,
    contracts: vault
      ? VAULT_VIEWS.map((functionName) => ({ address: vault, abi: missionVaultAbi, functionName }) as const)
      : [],
    query: { enabled: !!vault, refetchInterval: 8_000 },
  })
  const fee = useReadContract({
    address: taxProcessor ?? undefined,
    abi: flapTaxProcessorAbi,
    functionName: "feeQuoteBalance",
    query: { enabled: !!taxProcessor, refetchInterval: 8_000 },
  })
  const r = q.data
  const big = (name: (typeof VAULT_VIEWS)[number]) => {
    const x = r?.[VAULT_VIEWS.indexOf(name)]
    return x && x.status === "success" && typeof x.result === "bigint" ? x.result : undefined
  }
  const b0 = r?.[0]
  const budgets = b0 && b0.status === "success" ? (b0.result as readonly [bigint, bigint, bigint, bigint]) : undefined
  return {
    isLoading: q.isPending,
    isError: q.isError || (b0 && b0.status === "failure"),
    refetch: async () => {
      await Promise.all([q.refetch(), fee.refetch()])
    },
    /** Mission budget (USD): free to open missions with, and reserved by open missions / unclaimed awards. */
    freeQuote: budgets?.[0],
    reservedQuote: budgets?.[1],
    freeTokens: budgets?.[2],
    reservedTokens: budgets?.[3],
    maxTokenReward: big("maxMissionTokenReward"),
    pendingRevenue: big("pendingRevenue"),
    totalRevenue: big("totalRevenue"),
    totalFunded: big("totalFunded"),
    studioBudget: big("studioBudget"),
    studioFunded: big("studioFunded"),
    studioDrawn: big("studioDrawn"),
    creatorClaimable: big("creatorClaimable"),
    creatorPaid: big("creatorPaid"),
    protocolClaimable: big("protocolClaimable"),
    protocolPaid: big("protocolPaid"),
    protocolRevenueBps: big("protocolRevenueBps"),
    taxPending: fee.data,
  }
}

export type VaultBudget = ReturnType<typeof useVaultBudget>

export function VaultBudgetPanel({
  vault,
  taxProcessor,
  symbol,
  budget,
  className,
}: {
  vault: Address
  taxProcessor: Address | null
  symbol: string
  budget: VaultBudget
  className?: string
}) {
  const qc = useQueryClient()
  const b = budget
  return (
    <div className={cn("flex flex-col gap-4 rounded-lg border bg-card p-4", className)}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <span className="text-sm font-medium">Mission Vault</span>
          <Tooltip>
            <TooltipTrigger asChild>
              <InfoIcon className="size-3.5 text-muted-foreground" />
            </TooltipTrigger>
            <TooltipContent className="max-w-64">
              Holds the mission budget (10% of the raise plus{" "}
              {b.protocolRevenueBps !== undefined ? pct(Number(revenueSplitBps(b.protocolRevenueBps).missions)) : "…"} of
              the vault&apos;s tax revenue) and 25% of supply for rewards. Tax reaches the vault when someone collects it.
            </TooltipContent>
          </Tooltip>
        </div>
        {taxProcessor ? (
          <div className="flex items-center gap-3">
            <span className="text-xs text-muted-foreground">
              Uncollected tax{" "}
              <TokenAmount value={b.taxPending ?? null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} className="text-foreground" />
            </span>
            <TxButton
              size="sm"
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
        <p className="text-sm text-destructive">Could not read the vault from the chain.</p>
      ) : (
        <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
          <StatTile
            label="Mission budget, free"
            loading={b.isLoading}
            value={<TokenAmount value={b.freeQuote ?? null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />}
            hint={
              b.pendingRevenue && b.pendingRevenue > 0n ? (
                <>
                  incl. <TokenAmount value={b.pendingRevenue} maxFractionDigits={2} /> pending
                </>
              ) : (
                <>
                  <TokenAmount value={b.totalRevenue ?? null} maxFractionDigits={2} /> tax received
                </>
              )
            }
          />
          <StatTile
            label="Mission budget, reserved"
            loading={b.isLoading}
            value={<TokenAmount value={b.reservedQuote ?? null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />}
            hint="by open missions / winners"
          />
          <StatTile
            label={`Free ${symbol || "tokens"}`}
            loading={b.isLoading}
            value={<TokenAmount value={b.freeTokens ?? null} />}
            hint={
              <>
                max <TokenAmount value={b.maxTokenReward ?? null} /> per mission
              </>
            }
          />
          <StatTile
            label={`Reserved ${symbol || "tokens"}`}
            loading={b.isLoading}
            value={<TokenAmount value={b.reservedTokens ?? null} />}
            hint={<span className="font-mono">{vault.slice(0, 10)}…</span>}
          />
        </div>
      )}
    </div>
  )
}
