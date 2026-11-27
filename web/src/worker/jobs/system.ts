// Owner: foundation. Housekeeping jobs.
import { lt, or, isNotNull } from "drizzle-orm"
import { schema } from "@/db/client"
import { defineJob, type AnyJobDefinition } from "./define"

export const SYSTEM_CLEANUP = "system.cleanup"

export const jobs: Array<AnyJobDefinition> = [
  defineJob({
    name: SYSTEM_CLEANUP,
    schedule: { cron: "17 * * * *" }, // hourly
    queue: { retryLimit: 1 },
    async handler(_job, { db, log }) {
      const now = new Date()
      const s = await db
        .delete(schema.sessions)
        .where(lt(schema.sessions.expiresAt, now))
        .returning()
      const n = await db
        .delete(schema.siweNonces)
        .where(
          or(
            lt(schema.siweNonces.expiresAt, now),
            isNotNull(schema.siweNonces.usedAt)
          )
        )
        .returning()
      log(`cleanup: ${s.length} sessions, ${n.length} nonces`)
    },
  }),
]
