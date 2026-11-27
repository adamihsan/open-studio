import { existsSync } from "node:fs"
import path from "node:path"
import { defineConfig } from "drizzle-kit"

// Load the repo-root .env (does not override real env vars). drizzle-kit runs from web/.
let dir = process.cwd()
while (!existsSync(path.join(dir, "pnpm-workspace.yaml")) && path.dirname(dir) !== dir) {
  dir = path.dirname(dir)
}
const rootEnv = path.join(dir, ".env")
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv)

export default defineConfig({
  dialect: "postgresql",
  schema: "./src/db/schema/index.ts",
  // Dev uses `drizzle-kit push` only: no migration files (avoids conflicts between agents).
  dbCredentials: {
    url: process.env.DATABASE_URL || "postgres://osp:osp@127.0.0.1:54329/osp",
  },
  // pg-boss owns the "pgboss" schema; never let push touch it.
  schemaFilter: ["public"],
  strict: false,
  verbose: false,
})
