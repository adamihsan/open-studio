/**
 * Enqueue background jobs from the web server (server fns / server routes).
 *
 *   await sendJob("generation.run", { generationId }, { singletonKey: generationId })
 *
 * The worker (`pnpm worker`) runs the handlers registered in `src/worker/jobs/*`.
 * This web-side pg-boss instance only sends: no maintenance, no schedules, no workers.
 */
import "@tanstack/react-start/server-only"
import { PgBoss, type SendOptions } from "pg-boss"
import { serverEnv } from "./env"

const g = globalThis as {
  __ospBoss?: Promise<PgBoss>
  __ospQueues?: Set<string>
}

function getBoss(): Promise<PgBoss> {
  g.__ospBoss ??= (async () => {
    const boss = new PgBoss({
      connectionString: serverEnv().DATABASE_URL,
      schema: "pgboss",
      application_name: "osp-web",
      supervise: false,
      schedule: false,
      max: 2,
    })
    boss.on("error", (err: Error) =>
      console.error("[pg-boss:web]", err.message)
    )
    await boss.start()
    return boss
  })().catch((err: unknown) => {
    g.__ospBoss = undefined
    throw err
  })
  return g.__ospBoss
}

export async function sendJob(
  name: string,
  data: object,
  options?: SendOptions
): Promise<string | null> {
  const boss = await getBoss()
  g.__ospQueues ??= new Set()
  if (!g.__ospQueues.has(name)) {
    // Idempotent; the worker creates queues with their real policy on boot.
    await boss.createQueue(name)
    g.__ospQueues.add(name)
  }
  return boss.send(name, data, options)
}
