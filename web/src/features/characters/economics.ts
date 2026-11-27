// Owner: agent C. Launch economics read from the chain (factory + vault factory), plus the pure math the
// wizard, character page and creator/admin surfaces share. Source of truth: contracts/src/CharacterEconomics.sol.
// The protocol shares are deploy-time parameters (0 allowed), so displayed percentages are derived from chain
// values; only the two vault revenue bps that no contract exposes as a view are mirrored here.
import { useReadContracts } from "wagmi"
import { characterLauncherFactoryAbi, missionVaultFactoryAbi } from "@/contracts"
import { deployment } from "@/lib/chain"

export const BPS = 10_000n
const E18 = 10n ** 18n

/** Mirrors CharacterEconomics.CREATOR_REVENUE_BPS / STUDIO_REVENUE_BPS (no view on-chain). */
export const CREATOR_REVENUE_BPS = 6000n
export const STUDIO_REVENUE_BPS = 1000n

export interface LaunchEconomics {
  /** Smallest accepted target (factory `minTargetRaise()`); undefined while loading. */
  minTargetRaise?: bigint
  /** The Portal's pool floor in quote (factory `minPoolQuote()`). */
  minPoolQuote?: bigint
  maxTarget: bigint
  poolRaiseBps?: bigint
  protocolRaiseBps?: bigint
  studioRaiseBps: bigint
  missionRaiseBps: bigint
  creatorRaiseBps: bigint
  protocolRevenueBps?: bigint
  totalSupply: bigint
  poolToken: bigint
  backerTokens: bigint
  missionReserve: bigint
  buyTaxBps: bigint
  sellTaxBps: bigint
  vaultFeeBps: bigint
  lpFeeBps: bigint
  taxDays: number
  protocolTreasury?: `0x${string}`
  /** True once the deploy-time shares (protocol, pool, min target) are read. */
  ready: boolean
  isError: boolean
}

/** Library constants, used only until the factory reads arrive (never for the protocol shares / minimum). */
const FIXED = {
  maxTarget: 10_000_000n * E18,
  studioRaiseBps: 1000n,
  missionRaiseBps: 1000n,
  creatorRaiseBps: 2500n,
  totalSupply: 1_000_000_000n * E18,
  poolToken: 250_000_000n * E18,
  backerTokens: 500_000_000n * E18,
  missionReserve: 250_000_000n * E18,
  buyTaxBps: 300n,
  sellTaxBps: 300n,
  vaultFeeBps: 8333n,
  lpFeeBps: 1667n,
  taxDays: 365,
}

const FACTORY_READS = [
  "minTargetRaise",
  "poolRaiseBps",
  "protocolRaiseBps",
  "STUDIO_RAISE_BPS",
  "MISSION_RAISE_BPS",
  "CREATOR_RAISE_BPS",
  "TOTAL_SUPPLY",
  "POOL_TOKEN",
  "BACKER_TOKENS",
  "MISSION_RESERVE",
  "BUY_TAX_BPS",
  "SELL_TAX_BPS",
  "VAULT_FEE_BPS",
  "LP_FEE_BPS",
  "TAX_DURATION",
  "MAX_TARGET",
  "minPoolQuote",
  "protocolTreasury",
] as const

export function useLaunchEconomics(): LaunchEconomics {
  const factory = deployment?.characterLauncherFactory
  const vaultFactory = deployment?.missionVaultFactory
  const q = useReadContracts({
    allowFailure: true,
    contracts: factory
      ? [
          ...FACTORY_READS.map(
            (functionName) =>
              ({ address: factory, abi: characterLauncherFactoryAbi, functionName }) as const
          ),
          ...(vaultFactory
            ? [{ address: vaultFactory, abi: missionVaultFactoryAbi, functionName: "protocolRevenueBps" } as const]
            : []),
        ]
      : [],
    query: { enabled: !!factory, staleTime: 60_000 },
  })
  const r = q.data
  const at = (name: (typeof FACTORY_READS)[number] | "protocolRevenueBps") => {
    const i = name === "protocolRevenueBps" ? FACTORY_READS.length : FACTORY_READS.indexOf(name)
    const x = r?.[i]
    return x && x.status === "success" ? (x.result as unknown) : undefined
  }
  const big = (name: Parameters<typeof at>[0]): bigint | undefined => {
    const v = at(name)
    return typeof v === "bigint" ? v : typeof v === "number" ? BigInt(v) : undefined
  }
  const taxDuration = big("TAX_DURATION")
  const e: LaunchEconomics = {
    minTargetRaise: big("minTargetRaise"),
    minPoolQuote: big("minPoolQuote"),
    poolRaiseBps: big("poolRaiseBps"),
    protocolRaiseBps: big("protocolRaiseBps"),
    studioRaiseBps: big("STUDIO_RAISE_BPS") ?? FIXED.studioRaiseBps,
    missionRaiseBps: big("MISSION_RAISE_BPS") ?? FIXED.missionRaiseBps,
    creatorRaiseBps: big("CREATOR_RAISE_BPS") ?? FIXED.creatorRaiseBps,
    totalSupply: big("TOTAL_SUPPLY") ?? FIXED.totalSupply,
    poolToken: big("POOL_TOKEN") ?? FIXED.poolToken,
    backerTokens: big("BACKER_TOKENS") ?? FIXED.backerTokens,
    missionReserve: big("MISSION_RESERVE") ?? FIXED.missionReserve,
    buyTaxBps: big("BUY_TAX_BPS") ?? FIXED.buyTaxBps,
    sellTaxBps: big("SELL_TAX_BPS") ?? FIXED.sellTaxBps,
    vaultFeeBps: big("VAULT_FEE_BPS") ?? FIXED.vaultFeeBps,
    lpFeeBps: big("LP_FEE_BPS") ?? FIXED.lpFeeBps,
    taxDays: taxDuration !== undefined ? Number(taxDuration / 86_400n) : FIXED.taxDays,
    maxTarget: big("MAX_TARGET") ?? FIXED.maxTarget,
    protocolTreasury: at("protocolTreasury") as `0x${string}` | undefined,
    protocolRevenueBps: big("protocolRevenueBps"),
    ready: false,
    isError: q.isError,
  }
  e.ready = e.minTargetRaise !== undefined && e.protocolRaiseBps !== undefined && e.poolRaiseBps !== undefined
  return e
}

export interface RaiseSplit {
  pool: bigint
  studio: bigint
  missions: bigint
  creator: bigint
  protocol: bigint
}

/** Same math as the launcher: each slice floor(R × bps / 10000), the pool keeps the rest (incl. dust). */
export function computeRaiseSplit(target: bigint, e: Pick<LaunchEconomics, "studioRaiseBps" | "missionRaiseBps" | "creatorRaiseBps"> & { protocolRaiseBps: bigint }): RaiseSplit {
  const studio = (target * e.studioRaiseBps) / BPS
  const missions = (target * e.missionRaiseBps) / BPS
  const creator = (target * e.creatorRaiseBps) / BPS
  const protocol = (target * e.protocolRaiseBps) / BPS
  return { pool: target - studio - missions - creator - protocol, studio, missions, creator, protocol }
}

/** Quote per 1 token (1e18 scaled) that backers pay: the target buys the backer tranche. */
export function backerPriceE18(target: bigint, backerTokens: bigint) {
  return backerTokens > 0n ? (target * E18) / backerTokens : 0n
}

/** Opening pool price (1e18 scaled): the pool quote against the pool tranche. */
export function openingPriceE18(poolQuote: bigint, poolToken: bigint) {
  return poolToken > 0n ? (poolQuote * E18) / poolToken : 0n
}

/** bps → "12.5%" (up to 2 decimals, trailing zeros trimmed). */
export function pct(bps: bigint | number, digits = 2) {
  const n = Number(bps) / 100
  return `${Number(n.toFixed(digits))}%`
}

/**
 * Post-launch tax split, in percentage points of each trade (e.g. 3% tax → creator 1.5). The VAULT fee slot
 * is split by the vault (creator / studio / protocol, missions take the rest incl. dust); LP keeps its slot.
 */
export function taxSplit(e: Pick<LaunchEconomics, "buyTaxBps" | "vaultFeeBps" | "lpFeeBps"> & { protocolRevenueBps: bigint }) {
  const tax = Number(e.buyTaxBps) / 100
  const vault = (tax * Number(e.vaultFeeBps)) / 10_000
  const lp = (tax * Number(e.lpFeeBps)) / 10_000
  const creator = (vault * Number(CREATOR_REVENUE_BPS)) / 10_000
  const studio = (vault * Number(STUDIO_REVENUE_BPS)) / 10_000
  const protocol = (vault * Number(e.protocolRevenueBps)) / 10_000
  const missions = vault - creator - studio - protocol
  return { tax, vault, lp, creator, studio, protocol, missions }
}

/** Vault revenue split in bps (missions take the rest). */
export function revenueSplitBps(protocolRevenueBps: bigint) {
  return {
    creator: CREATOR_REVENUE_BPS,
    studio: STUDIO_REVENUE_BPS,
    protocol: protocolRevenueBps,
    missions: BPS - CREATOR_REVENUE_BPS - STUDIO_REVENUE_BPS - protocolRevenueBps,
  }
}

/** Percentage points → "1.5%". */
export function points(n: number) {
  return `${Number(n.toFixed(2))}%`
}
