/**
 * Worker entrypoint: `pnpm worker` (from repo root). Starts pg-boss, registers every job
 * from ./jobs and runs the chain indexer from ./indexer. Never crash-loops on a missing
 * DB or RPC: it retries with backoff and logs once per distinct error.
 *
 * Flags: --no-indexer, --no-jobs, --reset-indexer (rewind the cursor; already-processed logs are skipped).
 */
import "@/server/load-env" // must be first: fills process.env from the repo-root .env
import { PgBoss } from "pg-boss"
import { db, getPool } from "@/db/client"
import { serverEnv } from "@/server/env"
import { allJobs } from "./jobs"
import type { JobContext } from "./jobs/define"
import { handlers } from "./indexer/registry"
import {
  resetIndexer,
  startIndexer,
  type RunningIndexer,
} from "./indexer/indexer"

const args = new Set(process.argv.slice(2))
const log = (...a: Array<unknown>) =>
  console.log(new Date().toISOString(), ...a)

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function startBoss(): Promise<PgBoss> {
  let delay = 1000
  let lastMsg = ""
  for (;;) {
    const boss = new PgBoss({
      connectionString: serverEnv().DATABASE_URL,
      schema: "pgboss",
      application_name: "osp-worker",
    })
    boss.on("error", (err: Error) => log("[pg-boss] error:", err.message))
    try {
      await boss.start()
      return boss
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err)
      if (msg !== lastMsg)
        log(`[worker] database not ready (${msg}); retrying...`)
      lastMsg = msg
      await boss.stop({ graceful: false }).catch(() => {})
      await sleep(delay)
      delay = Math.min(delay * 2, 15_000)
    }
  }
}

async function registerJobs(boss: PgBoss) {
  const ctx: JobContext = {
    db,
    boss,
    send: (name, data, options) => boss.send(name, data, options),
    log: (...a) => log("[job]", ...a),
  }
  for (const def of allJobs) {
    await boss.createQueue(def.name, def.queue)
    // The queue may already exist (e.g. created by the web's sendJob): apply the policy.
    if (def.queue) await boss.updateQueue(def.name, def.queue)
    await boss.work(def.name, { batchSize: 1, ...def.work }, async (jobs) => {
      for (const job of jobs) {
        await def.handler(job, {
          ...ctx,
          log: (...a) => log(`[job:${def.name}]`, ...a),
        })
      }
    })
    if (def.schedule) {
      await boss.schedule(
        def.name,
        def.schedule.cron,
        def.schedule.data ?? null,
        def.schedule.options
      )
    }
  }
  log(
    `[worker] ${allJobs.length} job(s) registered: ${allJobs.map((j) => j.name).join(", ") || "-"}`
  )
}

async function main() {
  serverEnv() // validate early
  const boss = await startBoss()
  log("[worker] pg-boss started")

  if (args.has("--reset-indexer")) {
    await resetIndexer()
    log("[worker] indexer cursor reset")
  }
  if (!args.has("--no-jobs")) await registerJobs(boss)

  let indexer: RunningIndexer | undefined
  if (!args.has("--no-indexer")) indexer = startIndexer({ handlers, boss, log })

  let stopping = false
  const shutdown = async (signal: string) => {
    if (stopping) return
    stopping = true
    log(`[worker] ${signal}: shutting down`)
    await indexer?.stop()
    await boss.stop({ graceful: true, timeout: 10_000 }).catch(() => {})
    await getPool()
      .end()
      .catch(() => {})
    process.exit(0)
  }
  process.on("SIGINT", () => void shutdown("SIGINT"))
  process.on("SIGTERM", () => void shutdown("SIGTERM"))
}

main().catch((err: unknown) => {
  console.error("[worker] fatal:", err)
  process.exit(1)
})
