// Owner: agent E. Live read of a dev toggle (only X_PROVIDER uses it): a non-blank process.env value wins,
// otherwise the repo-root .env is re-read when it changes, so the local X stub can be switched on/off
// without restarting the dev server and worker. Everything else (credentials, admins, tuning) goes
// through serverEnv() in @/server/env.
import "@tanstack/react-start/server-only"
import { readFileSync, statSync } from "node:fs"
import path from "node:path"
import { parseEnv } from "node:util"
import { REPO_ROOT } from "@/server/load-env"

let cache: { mtimeMs: number; values: Record<string, string | undefined> } | undefined

function fileEnv(): Record<string, string | undefined> {
  const file = path.join(REPO_ROOT, ".env")
  try {
    const { mtimeMs } = statSync(file)
    if (!cache || cache.mtimeMs !== mtimeMs) {
      cache = { mtimeMs, values: parseEnv(readFileSync(file, "utf8")) }
    }
    return cache.values
  } catch {
    return {}
  }
}

export function liveEnv(name: string): string | undefined {
  const p = process.env[name]?.trim()
  if (p) return p
  const f = fileEnv()[name]?.trim()
  return f || undefined
}
