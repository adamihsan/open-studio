import { CheckIcon, CopyIcon, ExternalLinkIcon } from "lucide-react"
import type { Address } from "viem"
import { Button } from "@/components/ui/button"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { useCopy } from "@/hooks/use-copy"
import { explorerAddressUrl } from "@/lib/chain"
import { cn } from "@/lib/utils"
import { hashSeed } from "./placeholder-art"

export function truncateAddress(address: string, chars = 4): string {
  if (address.length <= 2 + chars * 2) return address
  return `${address.slice(0, 2 + chars)}…${address.slice(-chars)}`
}

/** Deterministic gradient avatar for an address. */
export function AddressAvatar({
  address,
  className,
}: {
  address: string
  className?: string
}) {
  const h = hashSeed(address.toLowerCase())
  const a = h % 360
  const b = (a + 70 + ((h >> 8) % 90)) % 360
  return (
    <span
      aria-hidden
      className={cn(
        "ring-hairline inline-block size-5 shrink-0 rounded-full",
        className
      )}
      style={{
        background: `conic-gradient(from ${(h >> 4) % 360}deg, oklch(0.75 0.17 ${a}), oklch(0.6 0.2 ${b}), oklch(0.75 0.17 ${a}))`,
      }}
    />
  )
}

/**
 * Truncated address with avatar, copy button and explorer link.
 *   <AddressDisplay address={creator} />                  // 0x1234…abcd [copy] [↗]
 *   <AddressDisplay address={a} label="you" avatar={false} />
 */
export function AddressDisplay({
  address,
  label,
  chars = 4,
  avatar = true,
  copy = true,
  explorer = true,
  className,
}: {
  address: Address | string
  /** Shown instead of the truncated address (e.g. "You", an X handle). */
  label?: React.ReactNode
  chars?: number
  avatar?: boolean
  copy?: boolean
  explorer?: boolean
  className?: string
}) {
  const { copy: doCopy, copied } = useCopy()
  return (
    <span
      className={cn(
        "inline-flex min-w-0 items-center gap-1.5 align-middle",
        className
      )}
    >
      {avatar ? <AddressAvatar address={address} /> : null}
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="truncate font-mono text-[0.85em]">
            {label ?? truncateAddress(address, chars)}
          </span>
        </TooltipTrigger>
        <TooltipContent>
          <span className="font-mono">{address}</span>
        </TooltipContent>
      </Tooltip>
      {copy ? (
        <Button
          type="button"
          variant="ghost"
          size="icon-xs"
          aria-label="Copy address"
          onClick={() => doCopy(address, "Address copied")}
        >
          {copied ? <CheckIcon /> : <CopyIcon />}
        </Button>
      ) : null}
      {explorer ? (
        <Button variant="ghost" size="icon-xs" asChild>
          <a
            href={explorerAddressUrl(address)}
            target="_blank"
            rel="noreferrer"
            aria-label="View on explorer"
          >
            <ExternalLinkIcon />
          </a>
        </Button>
      ) : null}
    </span>
  )
}
