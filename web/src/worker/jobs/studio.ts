// Owner: agent S (studio budget).
//   studio.drops  : hourly, creates the day's scheduled drops per character from its budget
//                   (features/studio/drops.server.ts; cadence table in features/studio/config.ts).
//   studio.settle : every 10 min, draws each character's confirmed undrawn spend from its
//                   MissionVault (drawStudio, attester = platform wallet) once it reaches
//                   SETTLE_MIN_USD (features/studio/settle.server.ts). Idempotent per batch.
import { runDropSchedule } from "@/features/studio/drops.server"
import { settleStudio } from "@/features/studio/settle.server"
import { defineJob, type AnyJobDefinition } from "./define"

export const STUDIO_DROPS_JOB = "studio.drops"
export const STUDIO_SETTLE_JOB = "studio.settle"

export const jobs: Array<AnyJobDefinition> = [
  defineJob<object>({
    name: STUDIO_DROPS_JOB,
    schedule: { cron: "7 * * * *" },
    queue: { retryLimit: 0, expireInSeconds: 600 },
    handler: async (_job, ctx) => {
      const n = await runDropSchedule({ send: ctx.send, log: ctx.log })
      if (n) ctx.log(`[studio] ${n} scheduled drop(s) created`)
    },
  }),
  defineJob<object>({
    name: STUDIO_SETTLE_JOB,
    schedule: { cron: "*/10 * * * *" },
    queue: { retryLimit: 0, expireInSeconds: 600 },
    handler: async (_job, ctx) => {
      const r = await settleStudio({ trigger: "schedule", log: ctx.log })
      if (r.skipped)
        ctx.log("[studio] settle skipped: another settle is running")
    },
  }),
]
