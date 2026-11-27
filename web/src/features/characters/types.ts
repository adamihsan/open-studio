// Owner: agent C. Wire types for the characters feature (client-safe; amounts are strings).
import type { AmountString } from "@/lib/amount"
import type { ManifestRights } from "./rights"

/** "failed" = deadline passed without reaching the target (backers can refund). */
export type CharacterStatus = "funding" | "launched" | "failed"

export interface CharacterManifestVariant {
  label: string
  url: string
  /** keccak256 of the image bytes. */
  hash: string
  contentType: string
}

/** Stored as JSON; `manifestHash` on-chain = keccak256 of the exact stored bytes. */
export interface CharacterManifest {
  /** v2 adds `rights`; v1 manifests have none. */
  schema: "osp.character/v1" | "osp.character/v2"
  name: string
  symbol: string
  description: string
  creator: string
  variants: Array<CharacterManifestVariant>
  rights?: ManifestRights
  createdAt: string
}

export interface CharacterListItem {
  launcher: string
  creator: string
  name: string
  symbol: string
  description: string
  coverUrl: string | null
  status: CharacterStatus
  target: AmountString
  raised: AmountString
  backerCount: number
  deadline: string | null
  launchedAt: string | null
  tokenAddress: string | null
  poolAddress: string | null
  vaultAddress: string | null
  /** Quote per token, 1e18 scaled. */
  priceE18: AmountString | null
  volumeQuote: AmountString
  tradeCount: number
  createdAt: string
}

export interface CharacterDetail extends CharacterListItem {
  manifestUri: string | null
  manifestHash: string | null
  /** Licence id the creator declared in the manifest, or null (no declaration). */
  rightsLicence: string | null
  meta: string | null
  salt: string | null
  reserveQuote: AmountString | null
  reserveToken: AmountString | null
  /** Executed raise split (indexed RaiseDistributed); null before launch / before it is indexed. */
  raiseSplit: {
    pool: AmountString
    studio: AmountString
    missions: AmountString
    creator: AmountString
    protocol: AmountString
  } | null
  variants: Array<{ id: number; label: string; url: string; isCover: boolean }>
}

export interface DirectoryStats {
  characters: number
  live: number
  funding: number
  pledged: AmountString
  volume: AmountString
  backers: number
}

export interface BackerRow {
  account: string
  pledged: AmountString
  /** Pledged minus refunded. */
  net: AmountString
  refunded: boolean
  claimed: AmountString
  pledges: number
}

export interface TradeRow {
  txHash: string
  logIndex: number
  trader: string
  side: "buy" | "sell"
  tokenAmount: AmountString
  quoteAmount: AmountString
  priceE18: AmountString
  timestamp: string
}

export interface Candle {
  t: string
  open: AmountString
  high: AmountString
  low: AmountString
  close: AmountString
  volume: AmountString
}

export interface CharacterActivity {
  backers: Array<BackerRow>
  trades: Array<TradeRow>
  candles: Array<Candle>
}

export interface PreparedLaunch {
  manifestUri: string
  manifestHash: `0x${string}`
  /** Flap metadata CID ("" when the upload failed; the launch still works). */
  meta: string
  metaError: string | null
}
