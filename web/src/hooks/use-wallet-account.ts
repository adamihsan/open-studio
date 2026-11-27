/**
 * `useAccount()` that reads as disconnected until this component has hydrated.
 *
 * Routes hydrate lazily (code-split Suspense boundaries), after WagmiProvider has already
 * reconnected the wallet. Reading the live account during hydration would render
 * "connected" UI over server HTML that was rendered disconnected (hydration mismatch).
 * Use this in any component whose output depends on the connected wallet.
 */
import { useAccount } from "wagmi"
import { useHydrated } from "./use-hydrated"

export function useWalletAccount() {
  const account = useAccount()
  const hydrated = useHydrated()
  if (hydrated) return account
  return {
    ...account,
    address: undefined,
    addresses: undefined,
    chain: undefined,
    chainId: undefined,
    connector: undefined,
    isConnected: false,
    isConnecting: false,
    isDisconnected: true,
    isReconnecting: false,
    status: "disconnected",
  } as unknown as typeof account
}
