// Owner: agent E. Admin: the protocol's share per Mission Vault (protocolClaimable()) and claimProtocol(),
// which is permissionless and always pays the treasury.
import { useQuery, useQueryClient } from "@tanstack/react-query"
import { LandmarkIcon } from "lucide-react"
import { useReadContracts } from "wagmi"
import { missionVaultAbi } from "@/contracts"
import { AddressDisplay } from "@/components/shared/address"
import { EmptyState } from "@/components/shared/empty-state"
import { SectionHeader } from "@/components/shared/section-header"
import { TokenAmount } from "@/components/shared/token-amount"
import { TxButton } from "@/components/shared/tx-button"
import { Skeleton } from "@/components/ui/skeleton"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { pct, useLaunchEconomics } from "@/features/characters/economics"
import { adminVaultsQuery } from "../functions"
import { QUOTE_SYMBOL } from "../lib"

export function ProtocolPanel() {
  const qc = useQueryClient()
  const econ = useLaunchEconomics()
  const q = useQuery(adminVaultsQuery)
  const vaults = q.data ?? []
  const reads = useReadContracts({
    allowFailure: true,
    contracts: vaults.flatMap((v) => [
      { address: v.vault, abi: missionVaultAbi, functionName: "protocolClaimable" } as const,
      { address: v.vault, abi: missionVaultAbi, functionName: "protocolPaid" } as const,
    ]),
    query: { enabled: vaults.length > 0, refetchInterval: 10_000 },
  })
  const val = (i: number) => {
    const x = reads.data?.[i]
    return x && x.status === "success" ? (x.result) : undefined
  }
  const totalClaimable = vaults.reduce((a, _v, i) => a + (val(i * 2) ?? 0n), 0n)

  return (
    <section className="flex flex-col gap-4">
      <SectionHeader
        title="Protocol share"
        description={
          econ.protocolRaiseBps !== undefined
            ? `${pct(econ.protocolRaiseBps)} of each raise is paid to the treasury at launch; the vaults hold the protocol's share of trading tax until someone calls claimProtocol() (anyone can; it always pays the treasury).`
            : "The protocol's share of each vault's tax revenue, claimable to the treasury."
        }
      />
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 text-sm">
        <span className="flex items-center gap-2">
          <span className="text-muted-foreground">Treasury</span>
          {econ.protocolTreasury ? <AddressDisplay address={econ.protocolTreasury} /> : <Skeleton className="h-4 w-28" />}
        </span>
        <span className="flex items-center gap-2">
          <span className="text-muted-foreground">Claimable now</span>
          <TokenAmount value={reads.data ? totalClaimable : null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />
        </span>
      </div>
      {q.isPending ? (
        <Skeleton className="h-24 w-full rounded-lg" />
      ) : q.isError ? (
        <p className="text-sm text-destructive">{q.error.message}</p>
      ) : !vaults.length ? (
        <EmptyState icon={LandmarkIcon} title="No vaults yet" description="Vaults appear once a character launches." />
      ) : (
        <div className="overflow-hidden rounded-lg border bg-card">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Character</TableHead>
                <TableHead className="hidden text-right sm:table-cell">At launch</TableHead>
                <TableHead className="hidden text-right md:table-cell">Paid</TableHead>
                <TableHead className="text-right">Claimable</TableHead>
                <TableHead className="w-24" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {vaults.map((v, i) => {
                const claimable = val(i * 2)
                return (
                  <TableRow key={v.vault}>
                    <TableCell>
                      <div className="flex flex-col">
                        <span className="text-sm">{v.name}</span>
                        <span className="font-mono text-xs text-muted-foreground">
                          ${v.symbol} · {v.vault.slice(0, 10)}…
                        </span>
                      </div>
                    </TableCell>
                    <TableCell className="hidden text-right sm:table-cell">
                      <TokenAmount value={v.raiseProtocol} maxFractionDigits={2} />
                    </TableCell>
                    <TableCell className="hidden text-right md:table-cell">
                      <TokenAmount value={val(i * 2 + 1) ?? null} maxFractionDigits={2} />
                    </TableCell>
                    <TableCell className="text-right">
                      <TokenAmount value={claimable ?? null} maxFractionDigits={2} />
                    </TableCell>
                    <TableCell className="text-right">
                      <TxButton
                        size="xs"
                        variant="outline"
                        disabled={!claimable || claimable <= 0n}
                        tx={() => ({
                          address: v.vault,
                          abi: missionVaultAbi,
                          functionName: "claimProtocol",
                          args: [] as const,
                        })}
                        options={{
                          pending: "Claiming protocol share…",
                          success: "Protocol share paid to the treasury",
                          errors: { NothingToClaim: "Nothing to claim" },
                          onSuccess: async () => {
                            await reads.refetch()
                            setTimeout(() => void qc.invalidateQueries({ queryKey: ["missions", "admin-vaults"] }), 2500)
                          },
                        }}
                      >
                        Claim
                      </TxButton>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </section>
  )
}
