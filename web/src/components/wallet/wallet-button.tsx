import { useEffect, useState } from "react"
import { Link } from "@tanstack/react-router"
import { useAccount, useConnect, useConnectors, type Connector } from "wagmi"
import {
  AtSignIcon,
  CheckIcon,
  ChevronDownIcon,
  CopyIcon,
  ExternalLinkIcon,
  FlaskConicalIcon,
  LayoutDashboardIcon,
  LogOutIcon,
  ShieldIcon,
  TriangleAlertIcon,
  WalletIcon,
} from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { AddressAvatar, truncateAddress } from "@/components/shared/address"
import { useCopy } from "@/hooks/use-copy"
import { useSignIn } from "@/hooks/use-sign-in"
import { APP_CHAIN_ID, appChain, explorerAddressUrl } from "@/lib/chain"
import { useSession } from "@/lib/session"
import { cn } from "@/lib/utils"
import { BnbChainLogo } from "./bnb-chain-logo"

function useMounted() {
  const [m, setM] = useState(false)
  useEffect(() => setM(true), [])
  return m
}

/** Connect -> Sign in (SIWE) -> account menu. Lives in the header; reuse anywhere. */
export function WalletButton({ className }: { className?: string }) {
  const mounted = useMounted()
  const { address, chainId, isConnected, isConnecting, isReconnecting } =
    useAccount()
  const { user, isLoading } = useSession()
  const { signIn, signOut, isSigningIn } = useSignIn()
  const [open, setOpen] = useState(false)

  if (!mounted || isReconnecting || (isConnected && isLoading)) {
    return <Skeleton className={cn("h-8 w-28 rounded-lg", className)} />
  }

  if (!isConnected || !address) {
    return (
      <>
        <Button
          className={className}
          onClick={() => setOpen(true)}
          disabled={isConnecting}
        >
          <WalletIcon data-icon="inline-start" />
          Connect
        </Button>
        <ConnectDialog
          open={open}
          onOpenChange={setOpen}
          onConnected={(a) => void signIn(a)}
        />
      </>
    )
  }

  const signedIn =
    !!user && user.address.toLowerCase() === address.toLowerCase()
  if (!signedIn) {
    return (
      <div className={cn("flex items-center gap-1", className)}>
        <Button onClick={() => void signIn()} disabled={isSigningIn}>
          {isSigningIn ? (
            <Spinner data-icon="inline-start" />
          ) : (
            <AddressAvatar address={address} className="size-4" />
          )}
          Sign in
        </Button>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label="Disconnect"
          onClick={() => void signOut()}
        >
          <LogOutIcon />
        </Button>
      </div>
    )
  }

  return (
    <AccountMenu
      address={address}
      chainId={chainId}
      isAdmin={user.isAdmin}
      xHandle={user.xHandle}
      onSignOut={() => void signOut()}
      className={className}
    />
  )
}

function AccountMenu({
  address,
  chainId,
  isAdmin,
  xHandle,
  onSignOut,
  className,
}: {
  address: string
  /** The wallet's current chain; anything but the app chain shows a wrong-network mark. */
  chainId: number | undefined
  isAdmin: boolean
  xHandle: string | null
  onSignOut: () => void
  className?: string
}) {
  const { copy, copied } = useCopy()
  const wrongNetwork = chainId !== undefined && chainId !== APP_CHAIN_ID
  const networkLabel = wrongNetwork
    ? `Wrong network: switch your wallet to ${appChain.name}`
    : appChain.name
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="outline"
          className={cn("pr-2 pl-1.5", className)}
          title={networkLabel}
        >
          <NetworkMark wrongNetwork={wrongNetwork} />
          <span className="sr-only">{networkLabel}, </span>
          <AddressAvatar address={address} />
          <span className="hidden font-mono text-xs sm:inline">
            {truncateAddress(address)}
          </span>
          <ChevronDownIcon data-icon="inline-end" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="flex items-center gap-2">
          <AddressAvatar address={address} />
          <span className="font-mono text-xs">
            {truncateAddress(address, 6)}
          </span>
        </DropdownMenuLabel>
        <div
          className={cn(
            "flex items-center gap-1.5 px-1.5 py-1 text-sm",
            wrongNetwork && "text-amber-600 dark:text-amber-400"
          )}
          title={networkLabel}
        >
          <NetworkMark wrongNetwork={wrongNetwork} />
          <span className="text-muted-foreground">Network</span>
          <span className="ml-auto truncate text-xs font-medium">
            {wrongNetwork ? "Wrong network" : appChain.name}
          </span>
        </div>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem
            onSelect={() => void copy(address, "Address copied")}
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
            Copy address
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <a
              href={explorerAddressUrl(address)}
              target="_blank"
              rel="noreferrer"
            >
              <ExternalLinkIcon />
              View on BscScan
            </a>
          </DropdownMenuItem>
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem asChild>
            <Link to="/missions" hash="x-account">
              <AtSignIcon />
              {xHandle ? (
                <span className="flex min-w-0 flex-1 items-center justify-between gap-2">
                  <span className="truncate font-mono text-xs">@{xHandle}</span>
                  <span className="text-xs text-muted-foreground">X linked</span>
                </span>
              ) : (
                "Link X account"
              )}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/creator">
              <LayoutDashboardIcon />
              Creator dashboard
            </Link>
          </DropdownMenuItem>
          {isAdmin ? (
            <DropdownMenuItem asChild>
              <Link to="/admin">
                <ShieldIcon />
                Admin
              </Link>
            </DropdownMenuItem>
          ) : null}
        </DropdownMenuGroup>
        <DropdownMenuSeparator />
        <DropdownMenuGroup>
          <DropdownMenuItem variant="destructive" onSelect={onSignOut}>
            <LogOutIcon />
            Sign out
          </DropdownMenuItem>
        </DropdownMenuGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** BNB Chain mark on the app chain, an amber warning on any other chain. */
function NetworkMark({ wrongNetwork }: { wrongNetwork: boolean }) {
  return wrongNetwork ? (
    <TriangleAlertIcon className="size-4 text-amber-600 dark:text-amber-400" />
  ) : (
    <BnbChainLogo className="size-4" />
  )
}

function ConnectDialog({
  open,
  onOpenChange,
  onConnected,
}: {
  open: boolean
  onOpenChange: (o: boolean) => void
  onConnected: (address: `0x${string}`) => void
}) {
  const connectors = useConnectors()
  const { connectAsync } = useConnect()
  const [pending, setPending] = useState<string | null>(null)

  // The generic "injected" connector duplicates EIP-6963 wallets; hide it if any were discovered.
  const discovered = connectors.filter(
    (c) => c.type === "injected" && c.id !== "injected"
  )
  const list = connectors.filter(
    (c) => !(c.id === "injected" && discovered.length > 0)
  )
  const hasBrowserWallet = typeof window !== "undefined" && "ethereum" in window

  async function connect(connector: Connector) {
    setPending(connector.uid)
    try {
      const res = await connectAsync({ connector })
      onOpenChange(false)
      const first = res.accounts[0]
      if (first)
        onConnected(
          typeof first === "string"
            ? first
            : (first as { address: `0x${string}` }).address
        )
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (!/reject|denied/i.test(msg)) toast.error(msg.split("\n")[0])
    } finally {
      setPending(null)
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-sm">
        <DialogHeader>
          <DialogTitle>Connect a wallet</DialogTitle>
          <DialogDescription>
            Then sign a message to prove it is you. No gas, no transaction.
          </DialogDescription>
        </DialogHeader>
        <div className="flex flex-col gap-2">
          {list.map((c) => {
            const isDev = c.type === "devWallet"
            const unavailable = c.id === "injected" && !hasBrowserWallet
            return (
              <Button
                key={c.uid}
                variant="outline"
                size="lg"
                className="h-12 justify-start gap-3"
                disabled={pending !== null || unavailable}
                onClick={() => void connect(c)}
              >
                {c.icon ? (
                  <img src={c.icon} alt="" className="size-6 rounded-md" />
                ) : isDev ? (
                  <FlaskConicalIcon />
                ) : (
                  <WalletIcon />
                )}
                <span className="flex flex-col items-start leading-tight">
                  <span>{c.id === "injected" ? "Browser wallet" : c.name}</span>
                  {isDev ? (
                    <span className="text-xs font-normal text-muted-foreground">
                      Local testing only
                    </span>
                  ) : unavailable ? (
                    <span className="text-xs font-normal text-muted-foreground">
                      No extension detected
                    </span>
                  ) : null}
                </span>
                {pending === c.uid ? <Spinner className="ml-auto" /> : null}
              </Button>
            )
          })}
        </div>
      </DialogContent>
    </Dialog>
  )
}
