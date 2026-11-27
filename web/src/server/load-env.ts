/**
 * Side-effect module: loads the repo-root `.env` into process.env (never overriding
 * variables already set in the real environment). Import it first in any plain-node
 * entrypoint (worker, scripts). The web server gets it via `@/server/env`.
 */
import "@tanstack/react-start/server-only"
import { existsSync } from "node:fs"
import path from "node:path"

/** Walks up from cwd to the directory containing pnpm-workspace.yaml. */
export function findRepoRoot(start: string = process.cwd()): string {
  let dir = path.resolve(start)
  for (;;) {
    if (existsSync(path.join(dir, "pnpm-workspace.yaml"))) return dir
    const parent = path.dirname(dir)
    if (parent === dir) return path.resolve(start)
    dir = parent
  }
}

export const REPO_ROOT = findRepoRoot()

const g = globalThis as { __ospEnvLoaded?: boolean }
if (!g.__ospEnvLoaded) {
  g.__ospEnvLoaded = true
  const file = path.join(REPO_ROOT, ".env")
  if (existsSync(file)) {
    // Node's built-in loader does not override already-set variables.
    process.loadEnvFile(file)
  }
}
