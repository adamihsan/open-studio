// Owner: agent E. Creator earnings for one character: the raise share paid at launch, the tax share the
// Mission Vault holds for the creator (claimCreator()), and what was already paid out.
import { useQueryClient } from "@tanstack/react-query"
import { WalletIcon } from "lucide-react"
import type { Address } from "viem"
import { missionVaultAbi } from "@/contracts"
import { StatTile } from "@/components/shared/stat-tile"
import { TokenAmount } from "@/components/shared/token-amount"
import { TxButton } from "@/components/shared/tx-button"
import { pct, revenueSplitBps, taxSplit, useLaunchEconomics, points } from "@/features/characters/economics"
import { formatAmount } from "@/lib/amount"
import { QUOTE_SYMBOL } from "../lib"
import type { VaultBudget } from "./vault-budget"

export function CreatorEarningsPanel({
  vault,
  raiseCreator,
  budget: b,
}: {
  vault: Address
  /** Wire amount from the index (RaiseDistributed.creatorAmount); null if not indexed yet. */
  raiseCreator: string | null
  budget: VaultBudget
}) {
  const qc = useQueryClient()
  const econ = useLaunchEconomics()
  const rev = b.protocolRevenueBps !== undefined ? revenueSplitBps(b.protocolRevenueBps) : null
  const tax =
    b.protocolRevenueBps !== undefined ? taxSplit({ ...econ, protocolRevenueBps: b.protocolRevenueBps }) : null
  const claimable = b.creatorClaimable
  const earned = claimable !== undefined && b.creatorPaid !== undefined ? claimable + b.creatorPaid : undefined
  return (
    <div className="flex flex-col gap-4 rounded-lg border bg-card p-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-col">
          <span className="text-sm font-medium">Your earnings</span>
          <span className="text-xs text-muted-foreground">
            {pct(econ.creatorRaiseBps)} of the raise at launch, then{" "}
            {tax ? points(tax.creator) : "…"} of every trade
            {rev ? ` (${pct(rev.creator)} of the vault's tax revenue)` : ""}.
          </span>
        </div>
        <TxButton
          size="sm"
          disabled={!claimable || claimable <= 0n}
          tx={() => ({ address: vault, abi: missionVaultAbi, functionName: "claimCreator", args: [] as const })}
          options={{
            pending: "Claiming creator earnings…",
            success: "Creator earnings claimed",
            errors: { NotCreator: "Only the creator can claim", NothingToClaim: "Nothing to claim yet" },
            onSuccess: async () => {
              await b.refetch()
              setTimeout(() => void qc.invalidateQueries({ queryKey: ["missions"] }), 2500)
            },
          }}
        >
          <WalletIcon data-icon="inline-start" />
          Claim {claimable !== undefined ? formatAmount(claimable, { maxFractionDigits: 2, symbol: QUOTE_SYMBOL }) : ""}
        </TxButton>
      </div>
      <div className="grid grid-cols-2 gap-x-6 gap-y-4 sm:grid-cols-4">
        <StatTile
          label="Received at launch"
          value={<TokenAmount value={raiseCreator} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />}
          hint="paid in the launch tx"
        />
        <StatTile
          label="Tax, claimable"
          loading={b.isLoading}
          value={<TokenAmount value={claimable ?? null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />}
          hint="incl. collected, not yet booked"
        />
        <StatTile
          label="Tax, paid out"
          loading={b.isLoading}
          value={<TokenAmount value={b.creatorPaid ?? null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />}
        />
        <StatTile
          label="Tax, earned total"
          loading={b.isLoading}
          value={<TokenAmount value={earned ?? null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />}
        />
      </div>
    </div>
  )
}
