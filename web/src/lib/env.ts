/**
 * Client-safe environment (VITE_* only). Safe to import anywhere.
 * Server secrets live in `@/server/env` and must never be imported from client code.
 *
 * Vite reads these from the repo-root `.env` (see `envDir` in vite.config.ts).
 * Values are inlined at build time; empty strings count as "unset".
 */
import { z } from "zod"

const emptyToUndefined = (v: unknown) => (v === "" ? undefined : v)

const clientEnvSchema = z.object({
  VITE_CHAIN_ENV: z.preprocess(
    emptyToUndefined,
    z.enum(["local", "testnet"]).default("local")
  ),
  VITE_RPC_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  /** Throwaway key the dev wallet uses when VITE_CHAIN_ENV=testnet (local dev only). */
  VITE_TESTNET_DEV_WALLET_KEY: z.preprocess(
    emptyToUndefined,
    z
      .string()
      .regex(/^0x[0-9a-fA-F]{64}$/)
      .optional()
  ),
  VITE_DEV_WALLET: z.preprocess(
    emptyToUndefined,
    z
      .enum(["0", "1", "true", "false"])
      .default("0")
      .transform((v) => v === "1" || v === "true")
  ),
})

export type ClientEnv = z.infer<typeof clientEnvSchema>

// In Vite (browser + SSR) values come from import.meta.env. In the plain-node worker
// (tsx) import.meta.env is undefined, so fall back to process.env, which the worker
// fills from the repo-root .env via `@/server/load-env` before anything else loads.
const nodeEnv = (
  globalThis as { process?: { env: Record<string, string | undefined> } }
).process?.env
const raw: Record<string, string | undefined> = import.meta.env ?? nodeEnv ?? {}

export const clientEnv: ClientEnv = clientEnvSchema.parse({
  VITE_CHAIN_ENV: raw.VITE_CHAIN_ENV,
  VITE_RPC_URL: raw.VITE_RPC_URL,
  VITE_DEV_WALLET: raw.VITE_DEV_WALLET,
  VITE_TESTNET_DEV_WALLET_KEY: raw.VITE_TESTNET_DEV_WALLET_KEY,
})
