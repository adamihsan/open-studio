// Owner: agent C. Small shared pieces for the character page.
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { useState } from "react"
import { CoinsIcon } from "lucide-react"
import { erc20Abi, flapAddresses } from "@/contracts"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useTx } from "@/hooks/use-tx"
import { cn } from "@/lib/utils"
import { formatAmount } from "@/lib/amount"
import { useLaunchEconomics } from "../economics"
import { STATUS_META } from "../lib"
import type { CharacterStatus } from "../types"

export function StatusBadge({
  status,
  className,
}: {
  status: CharacterStatus
  className?: string
}) {
  const m = STATUS_META[status]
  return (
    <Badge variant={m.variant} className={className}>
      {m.label}
    </Badge>
  )
}

const USD_STEP = 100n * 10n ** 18n

/**
 * Mints test USD (open mint on the testnet stablecoin) to the connected wallet. Defaults to the factory's
 * minimum target (enough to complete a minimum raise alone); pass `amount` (e.g. what a raise still needs).
 * Rounded up to a whole 100 USD.
 */
export function GetTestUsdButton({
  onMinted,
  className,
  size = "xs",
  amount,
}: {
  onMinted?: () => void | Promise<void>
  className?: string
  size?: "xs" | "sm" | "default"
  amount?: bigint
}) {
  const { address } = useWalletAccount()
  const econ = useLaunchEconomics()
  const tx = useTx()
  const [busy, setBusy] = useState(false)
  const raw = amount ?? econ.minTargetRaise
  const mint =
    raw !== undefined && raw > 0n
      ? ((raw + USD_STEP - 1n) / USD_STEP) * USD_STEP
      : undefined
  const label = mint !== undefined ? formatAmount(mint, { compact: false }) : "…"
  return (
    <Button
      type="button"
      variant="outline"
      size={size}
      className={cn(className)}
      disabled={!address || busy || mint === undefined}
      onClick={async () => {
        if (!address || mint === undefined) return
        setBusy(true)
        await tx.send(
          {
            address: flapAddresses.usd,
            abi: erc20Abi,
            functionName: "mint",
            args: [address, mint],
          },
          {
            pending: `Minting ${label} test USD…`,
            success: `Minted ${label} test USD`,
            onSuccess: onMinted,
          }
        )
        setBusy(false)
      }}
    >
      {busy ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <CoinsIcon data-icon="inline-start" />
      )}
      Get {label} test USD
    </Button>
  )
}

export function Panel({
  title,
  action,
  children,
  className,
}: {
  title?: React.ReactNode
  action?: React.ReactNode
  children: React.ReactNode
  className?: string
}) {
  return (
    <section
      className={cn(
        "flex flex-col gap-4 rounded-lg border bg-card p-4",
        className
      )}
    >
      {title || action ? (
        <div className="flex items-center justify-between gap-3">
          {title ? <h2 className="text-sm font-medium">{title}</h2> : <span />}
          {action}
        </div>
      ) : null}
      {children}
    </section>
  )
}

export function KV({
  k,
  v,
  className,
}: {
  k: React.ReactNode
  v: React.ReactNode
  className?: string
}) {
  return (
    <div
      className={cn(
        "flex items-baseline justify-between gap-3 text-sm",
        className
      )}
    >
      <span className="shrink-0 text-muted-foreground">{k}</span>
      <span className="min-w-0 truncate text-right">{v}</span>
    </div>
  )
}
