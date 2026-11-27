/**
 * Server-only environment. NEVER import from client code (import protection will
 * flag it). Read via `serverEnv()` (memoized, validated with zod on first access).
 */
import "@tanstack/react-start/server-only"
import { z } from "zod"
import { isAddress, isHex } from "viem"
import { REPO_ROOT } from "./load-env"
import path from "node:path"

const blank = (v: unknown) =>
  typeof v === "string" && v.trim() === "" ? undefined : v

const DEV_SESSION_SECRET = "dev-only-insecure-session-secret-change-me-0000"

const schema = z
  .object({
    NODE_ENV: z.preprocess(blank, z.string().default("development")),
    DATABASE_URL: z.preprocess(
      blank,
      z.string().default("postgres://osp:osp@127.0.0.1:54329/osp")
    ),
    SESSION_SECRET: z.preprocess(blank, z.string().min(32).optional()),
    OPENROUTER_API_KEY: z.preprocess(blank, z.string().optional()),
    X_BEARER_TOKEN: z.preprocess(blank, z.string().optional()),
    /** "Sign in with X" (OAuth 2.0 PKCE) client; linking via OAuth is offered only when both are set. */
    X_CLIENT_ID: z.preprocess(blank, z.string().optional()),
    X_CLIENT_SECRET: z.preprocess(blank, z.string().optional()),
    /** Minutes between X metrics polls for open missions. */
    X_METRICS_POLL_MINUTES: z.preprocess(
      blank,
      z.coerce.number().int().min(1).default(15)
    ),
    /** Minimum pending fee quote (whole USD) before the worker calls TaxProcessor.dispatch(). */
    TAX_DISPATCH_MIN_USD: z.preprocess(
      blank,
      z.coerce.number().min(0).default(1)
    ),
    /** "mock" forces the free mock generation provider even when OPENROUTER_API_KEY is set. */
    GENERATION_PROVIDER: z.preprocess(
      blank,
      z
        .string()
        .transform((v) => v.toLowerCase())
        .optional()
    ),
    /** Studio drop director model on OpenRouter (default: DIRECTOR_CONFIG in features/studio/config.ts). */
    DROP_DIRECTOR_MODEL: z.preprocess(blank, z.string().optional()),
    /**
     * Video fallback model when the primary (HeyGen) rejects a submit. Off by default so the
     * cost of a video stays predictable: a rejected submit fails and refunds instead.
     * 1 = fall back to Seedance (about 3x the provider cost).
     */
    VIDEO_FALLBACK: z.preprocess(
      blank,
      z
        .enum(["0", "1", "true", "false"])
        .default("0")
        .transform((v) => v === "1" || v === "true")
    ),
    /**
     * Platform / attester signer. Optional so the app boots without it; accepted with or
     * without 0x. A malformed value becomes undefined here and getPlatformWalletClient()
     * reports it, so a bad key never takes the whole app down.
     */
    DEPLOYER_PRIVATE_KEY: z.preprocess(
      blank,
      z
        .string()
        .transform((v) => {
          const k = v.trim().startsWith("0x") ? v.trim() : `0x${v.trim()}`
          return isHex(k) && k.length === 66 ? k : undefined
        })
        .optional()
    ),
    /** Comma-separated admin wallet addresses. */
    ADMIN_ADDRESSES: z.preprocess(
      blank,
      z
        .string()
        .default("")
        .transform((v) =>
          v
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean)
        )
        .refine(
          (list) => list.every((a) => isAddress(a)),
          "invalid address in list"
        )
        .transform((list) => list.map((a) => a.toLowerCase()))
    ),
    /** Server-side RPC override; defaults to the client RPC for the chain env. */
    RPC_URL: z.preprocess(blank, z.url().optional()),
    /** Indexer: first block to scan when no cursor exists yet. */
    INDEXER_START_BLOCK: z.preprocess(blank, z.coerce.bigint().optional()),
    /** Default: 0 on the local anvil fork (no reorgs, automine), 2 on testnet. */
    INDEXER_CONFIRMATIONS: z.preprocess(
      blank,
      z.coerce.number().int().min(0).optional()
    ),
    INDEXER_BLOCK_RANGE: z.preprocess(
      blank,
      z.coerce.number().int().min(1).default(2000)
    ),
    INDEXER_POLL_MS: z.preprocess(
      blank,
      z.coerce.number().int().min(250).default(2000)
    ),
    /** Where local-disk storage writes files. Relative paths resolve from the repo root. */
    MEDIA_DIR: z.preprocess(blank, z.string().default(".data/media")),
    /** Absolute origin used to build public media URLs (optional; default is a relative /media/... URL). */
    PUBLIC_BASE_URL: z.preprocess(blank, z.url().optional()),
  })
  .transform((env) => {
    const isProd = env.NODE_ENV === "production"
    if (!env.SESSION_SECRET && isProd) {
      throw new Error("SESSION_SECRET is required in production")
    }
    return {
      ...env,
      isProd,
      SESSION_SECRET: env.SESSION_SECRET ?? DEV_SESSION_SECRET,
      MEDIA_DIR: path.resolve(REPO_ROOT, env.MEDIA_DIR),
    }
  })

export type ServerEnv = z.infer<typeof schema>

let cached: ServerEnv | undefined

export function serverEnv(): ServerEnv {
  if (!cached) {
    const parsed = schema.safeParse(process.env)
    if (!parsed.success) {
      throw new Error(
        `Invalid server environment:\n${z.prettifyError(parsed.error)}`
      )
    }
    cached = parsed.data
  }
  return cached
}
