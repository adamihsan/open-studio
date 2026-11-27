// Owner: agent C. Live chain reads (wagmi) for the character page: the source of truth for
// status, raised, claimable and balances, independent of the indexer.
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { useQueryClient } from "@tanstack/react-query"
import { useCallback } from "react"
import { useReadContract, useReadContracts } from "wagmi"
import { zeroAddress, type Address } from "viem"
import {
  characterLauncherAbi,
  erc20Abi,
  flapAddresses,
  flapTaxTokenAbi,
  uniswapV2PairAbi,
} from "@/contracts"
import { syncCharacterFn } from "./functions"

const POLL = 4_000

export type ChainStatus = "funding" | "launched" | "refunding"
const STATUS = ["funding", "launched", "refunding"] as const

export function useLauncherInfo(launcher: Address) {
  const q = useReadContract({
    address: launcher,
    abi: characterLauncherAbi,
    functionName: "info",
    query: { refetchInterval: POLL },
  })
  const info = q.data
  return {
    ...q,
    info,
    status: info ? STATUS[info.status] : undefined,
    token: info && info.token !== zeroAddress ? info.token : undefined,
    pool: info && info.pool !== zeroAddress ? info.pool : undefined,
    vault: info && info.vault !== zeroAddress ? info.vault : undefined,
  }
}

/** Account-specific launcher + USD reads. */
export function useBackerState(launcher: Address) {
  const { address } = useWalletAccount()
  const a = address ?? zeroAddress
  const q = useReadContracts({
    contracts: [
      {
        address: launcher,
        abi: characterLauncherAbi,
        functionName: "contributionOf",
        args: [a],
      },
      {
        address: launcher,
        abi: characterLauncherAbi,
        functionName: "claimable",
        args: [a],
      },
      {
        address: launcher,
        abi: characterLauncherAbi,
        functionName: "claimed",
        args: [a],
      },
      {
        address: launcher,
        abi: characterLauncherAbi,
        functionName: "entitlementOf",
        args: [a],
      },
      {
        address: flapAddresses.usd,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [a],
      },
      {
        address: flapAddresses.usd,
        abi: erc20Abi,
        functionName: "allowance",
        args: [a, launcher],
      },
    ],
    allowFailure: false,
    query: { enabled: !!address, refetchInterval: POLL },
  })
  const [
    contribution,
    claimable,
    claimed,
    entitlement,
    usdBalance,
    usdAllowance,
  ] = q.data ?? []
  return {
    ...q,
    address,
    contribution,
    claimable,
    claimed,
    entitlement,
    usdBalance,
    usdAllowance,
  }
}

/** Pool reserves (ordered quote/token), tax rates and the account's trading balances. */
export function useMarketState(
  token: Address | undefined,
  pool: Address | undefined
) {
  const { address } = useWalletAccount()
  const a = address ?? zeroAddress
  const enabled = !!token && !!pool
  const t = token ?? zeroAddress
  const p = pool ?? zeroAddress
  const market = useReadContracts({
    contracts: [
      { address: p, abi: uniswapV2PairAbi, functionName: "getReserves" },
      { address: t, abi: flapTaxTokenAbi, functionName: "buyTaxRate" },
      { address: t, abi: flapTaxTokenAbi, functionName: "sellTaxRate" },
      { address: t, abi: flapTaxTokenAbi, functionName: "taxExpirationTime" },
      { address: t, abi: flapTaxTokenAbi, functionName: "taxProcessor" },
    ],
    allowFailure: false,
    query: { enabled, refetchInterval: POLL },
  })
  const wallet = useReadContracts({
    contracts: [
      { address: t, abi: erc20Abi, functionName: "balanceOf", args: [a] },
      {
        address: flapAddresses.usd,
        abi: erc20Abi,
        functionName: "balanceOf",
        args: [a],
      },
      {
        address: t,
        abi: erc20Abi,
        functionName: "allowance",
        args: [a, flapAddresses.dexRouter],
      },
      {
        address: flapAddresses.usd,
        abi: erc20Abi,
        functionName: "allowance",
        args: [a, flapAddresses.dexRouter],
      },
    ],
    allowFailure: false,
    query: { enabled: enabled && !!address, refetchInterval: POLL },
  })
  const [reserves, buyTax, sellTax, taxExpiration, taxProcessor] =
    market.data ?? []
  const quoteIs0 =
    !!token && flapAddresses.usd.toLowerCase() < token.toLowerCase()
  const reserveQuote = reserves
    ? quoteIs0
      ? reserves[0]
      : reserves[1]
    : undefined
  const reserveToken = reserves
    ? quoteIs0
      ? reserves[1]
      : reserves[0]
    : undefined
  const [tokenBalance, usdBalance, tokenAllowance, usdAllowance] =
    wallet.data ?? []
  return {
    isLoading: market.isLoading,
    isError: market.isError,
    reserveQuote,
    reserveToken,
    priceE18:
      reserveQuote !== undefined && reserveToken
        ? (reserveQuote * 10n ** 18n) / reserveToken
        : undefined,
    buyTaxBps: buyTax !== undefined ? Number(buyTax) : undefined,
    sellTaxBps: sellTax !== undefined ? Number(sellTax) : undefined,
    taxExpiration,
    taxProcessor,
    tokenBalance,
    usdBalance,
    tokenAllowance,
    usdAllowance,
    refetch: async () => {
      await Promise.all([market.refetch(), wallet.refetch()])
    },
  }
}

/** After a tx: refetch chain reads, push chain state into the DB, refresh server queries. */
export function useAfterTx(launcher: Address) {
  const queryClient = useQueryClient()
  return useCallback(async () => {
    await syncCharacterFn({ data: { launcher } }).catch(() => undefined)
    await queryClient.invalidateQueries()
  }, [launcher, queryClient])
}
