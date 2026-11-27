/**
 * Job definition helpers (owner: foundation).
 *
 * A job file exports `jobs: AnyJobDefinition[]`. The worker creates each queue, starts a
 * worker for it and (optionally) a cron schedule. Enqueue from the web server with
 * `sendJob(name, data)` from `@/server/jobs`, or from a job/indexer handler with `ctx.send`.
 *
 *   export const GENERATE = "generation.run"
 *   export interface GeneratePayload { generationId: string }
 *   export const jobs = [
 *     defineJob<GeneratePayload>({
 *       name: GENERATE,
 *       queue: { retryLimit: 2, retryDelay: 10, expireInSeconds: 600 },
 *       work: { localConcurrency: 2 },
 *       async handler(job, ctx) { ... job.data.generationId ... },
 *     }),
 *   ]
 *
 * Handlers must be idempotent: pg-boss retries failed jobs (at-least-once delivery).
 * Throwing marks the job failed (and retried up to retryLimit).
 */
import type {
  Job,
  PgBoss,
  Queue,
  ScheduleOptions,
  SendOptions,
  WorkOptions,
} from "pg-boss"
import type { Db } from "@/db/client"

export interface JobContext {
  db: Db
  boss: PgBoss
  /** Enqueue another job. */
  send: (
    name: string,
    data: object,
    options?: SendOptions
  ) => Promise<string | null>
  log: (...args: Array<unknown>) => void
}

export interface JobDefinition<T extends object = object> {
  /** Queue name. Namespace by feature: "generation.*", "missions.*", "studio.*". */
  name: string
  handler: (job: Job<T>, ctx: JobContext) => Promise<unknown>
  /** Queue-level policy (retries, expiry, retention). */
  queue?: Omit<Queue, "name">
  /** Worker polling / concurrency options. Jobs are handled one at a time per worker. */
  work?: Pick<WorkOptions, "pollingIntervalSeconds" | "localConcurrency">
  /** Optional cron schedule (UTC), e.g. "*\/5 * * * *". */
  schedule?: { cron: string; data?: object; options?: ScheduleOptions }
}

export type AnyJobDefinition = JobDefinition<any>

export function defineJob<T extends object>(
  def: JobDefinition<T>
): JobDefinition<T> {
  return def
}
