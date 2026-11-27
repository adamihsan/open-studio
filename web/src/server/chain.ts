/**
 * Server-side chain clients.
 *  - `publicClient`: shared read client (RPC_URL override, else the chain-env default).
 *  - `getPlatformWalletClient()`: signs with DEPLOYER_PRIVATE_KEY (platform / attester).
 *    Throws if the key is not configured. Never expose the key or this client to the browser.
 */
import "@tanstack/react-start/server-only"
import {
  createWalletClient,
  http,
  type Account,
  type WalletClient,
  type Chain,
  type Transport,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { appChain, createAppPublicClient, RPC_URL } from "@/lib/chain"
import { serverEnv } from "./env"

export const serverRpcUrl = (): string => serverEnv().RPC_URL ?? RPC_URL

let _public: ReturnType<typeof createAppPublicClient> | undefined
/** Lazily-created shared public client. */
export function getPublicClient() {
  _public ??= createAppPublicClient(serverRpcUrl())
  return _public
}

let _wallet: WalletClient<Transport, Chain, Account> | undefined
/** Platform signer (DEPLOYER_PRIVATE_KEY). Use for attestations / platform txs only. */
export function getPlatformWalletClient(): WalletClient<
  Transport,
  Chain,
  Account
> {
  if (!_wallet) {
    const key = serverEnv().DEPLOYER_PRIVATE_KEY
    if (!key)
      throw new Error(
        "DEPLOYER_PRIVATE_KEY is not configured (or is not a 32-byte hex key)"
      )
    _wallet = createWalletClient({
      account: privateKeyToAccount(key),
      chain: appChain,
      transport: http(serverRpcUrl()),
    })
  }
  return _wallet
}

/** Platform signer account (e.g. for signing attestations off-chain). */
export function getPlatformAccount() {
  return getPlatformWalletClient().account
}
