/**
 * DEV-ONLY wagmi connector (enabled with VITE_DEV_WALLET=1). Signs locally with anvil's
 * well-known test account #1 so the whole app can be driven in a browser without an
 * extension. Account #0 is the deployer and is intentionally NOT used.
 *
 * NEVER enable on a public deployment: the key below is public knowledge.
 */
import { createConnector } from "wagmi"
import {
  createPublicClient,
  createWalletClient,
  http,
  numberToHex,
  type Address,
  type EIP1193RequestFn,
  type Hex,
} from "viem"
import { privateKeyToAccount } from "viem/accounts"
import { appChain, RPC_URL } from "./chain"
import { clientEnv } from "./env"

/**
 * anvil / hardhat default account #1 (public test key). On testnet a throwaway key from
 * VITE_TESTNET_DEV_WALLET_KEY is used instead, because funds on the public key get swept.
 */
const ANVIL_KEY_1: Hex =
  "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d"
export const DEV_WALLET_PRIVATE_KEY: Hex =
  clientEnv.VITE_CHAIN_ENV === "testnet" && clientEnv.VITE_TESTNET_DEV_WALLET_KEY
    ? (clientEnv.VITE_TESTNET_DEV_WALLET_KEY as Hex)
    : ANVIL_KEY_1
export const devAccount = privateKeyToAccount(DEV_WALLET_PRIVATE_KEY)
export const DEV_WALLET_ADDRESS: Address = devAccount.address // 0x70997970C51812dc3A010C7d01b50e0d17dc79C8

const STORAGE_KEY = "devWallet.connected"

function makeClients() {
  const transport = http(RPC_URL)
  const wallet = createWalletClient({
    account: devAccount,
    chain: appChain,
    transport,
  })
  const pub = createPublicClient({ chain: appChain, transport })
  return { wallet, pub }
}

/** Minimal EIP-1193 provider: signs locally, forwards reads to the RPC. */
function makeProvider() {
  const { wallet, pub } = makeClients()
  const request = (async ({
    method,
    params,
  }: {
    method: string
    params?: unknown
  }) => {
    const p = (params ?? []) as Array<unknown>
    switch (method) {
      case "eth_accounts":
      case "eth_requestAccounts":
        return [devAccount.address]
      case "eth_chainId":
        return numberToHex(appChain.id)
      case "net_version":
        return String(appChain.id)
      case "personal_sign":
        return devAccount.signMessage({ message: { raw: p[0] as Hex } })
      case "eth_signTypedData_v4": {
        const typed = typeof p[1] === "string" ? JSON.parse(p[1]) : p[1]
        return devAccount.signTypedData(typed)
      }
      case "eth_sendTransaction": {
        const tx = p[0] as {
          to?: Address
          data?: Hex
          value?: Hex
          gas?: Hex
        }
        return wallet.sendTransaction({
          to: tx.to,
          data: tx.data,
          value: tx.value ? BigInt(tx.value) : undefined,
          gas: tx.gas ? BigInt(tx.gas) : undefined,
        })
      }
      case "wallet_switchEthereumChain":
      case "wallet_addEthereumChain":
        return null
      case "wallet_requestPermissions":
      case "wallet_getPermissions":
        return [{ parentCapability: "eth_accounts" }]
      default:
        return pub.request({ method, params } as never)
    }
  }) as EIP1193RequestFn
  return { request, on: () => {}, removeListener: () => {} }
}

export function devWallet() {
  type Provider = ReturnType<typeof makeProvider>
  let provider: Provider | undefined
  return createConnector<Provider>((config) => ({
    id: "devWallet",
    name: "Dev wallet (anvil #1)",
    type: "devWallet",
    async connect(parameters) {
      await config.storage?.setItem(STORAGE_KEY, true as never)
      const accounts = parameters?.withCapabilities
        ? [{ address: devAccount.address, capabilities: {} }]
        : [devAccount.address]
      config.emitter.emit("connect", {
        accounts: [devAccount.address],
        chainId: appChain.id,
      })
      return { accounts: accounts as never, chainId: appChain.id }
    },
    async disconnect() {
      await config.storage?.removeItem(STORAGE_KEY)
    },
    async getAccounts() {
      return [devAccount.address]
    },
    async getChainId() {
      return appChain.id
    },
    async getProvider() {
      provider ??= makeProvider()
      return provider
    },
    // No getClient(): wagmi then builds its client on top of getProvider(), so writes go
    // through the provider's eth_sendTransaction above and are signed locally. A client with
    // an http transport would forward eth_sendTransaction to the RPC, which only anvil accepts.
    async isAuthorized() {
      return !!(await config.storage?.getItem(STORAGE_KEY))
    },
    async switchChain() {
      return appChain
    },
    onAccountsChanged() {},
    onChainChanged() {},
    onDisconnect() {
      config.emitter.emit("disconnect")
    },
  }))
}
