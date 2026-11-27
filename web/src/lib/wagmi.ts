/**
 * wagmi config: one chain (BSC testnet id 97, local fork or remote), injected wallets
 * (EIP-6963 discovery), plus the dev wallet when VITE_DEV_WALLET=1.
 *
 * Use wagmi hooks directly (useAccount, useReadContract, ...) and `useTx` from
 * `@/hooks/use-tx` for writes. For imperative calls use `wagmiConfig` with @wagmi/core
 * actions (re-exported by "wagmi/actions").
 */
import { createConfig, http } from "wagmi"
import { injected } from "wagmi/connectors"
import { appChain, RPC_URL } from "./chain"
import { clientEnv } from "./env"
import { devWallet } from "./dev-wallet"

export const DEV_WALLET_ENABLED = clientEnv.VITE_DEV_WALLET

export const wagmiConfig = createConfig({
  chains: [appChain],
  connectors: [injected(), ...(DEV_WALLET_ENABLED ? [devWallet()] : [])],
  transports: { [appChain.id]: http(RPC_URL) },
  multiInjectedProviderDiscovery: true,
  ssr: true,
})

declare module "wagmi" {
  interface Register {
    config: typeof wagmiConfig
  }
}
