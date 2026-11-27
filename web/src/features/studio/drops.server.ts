/**
 * Automatic drops (server-only). Hourly, for each launched character with budget, the cadence
 * table (config DROP_CADENCE) gives N drops per UTC day, spread evenly: by hour h the number
 * of scheduled drops due is min(N, floor(N*h/24) + 1). One drop is created per character per
 * tick when behind. The last `videosPerDay` slots of the day are videos. Each drop is
 * directed by the LLM (director.server.ts) inside the normal generation job.
 */
import "@tanstack/react-start/server-only"
import { eq, isNotNull, or } from "drizzle-orm"
import type { Address } from "viem"
import { db, schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import { isAdmin, httpError } from "@/server/auth"
import { getStudioStatus, BudgetError } from "./budget.server"
import {
  createDropGeneration,
  failAndRelease,
  generationJobName,
  GenerationInputError,
  type JobCtx,
} from "./generation.server"
import { DROP_TIER, MAX_MANUAL_DROPS_PER_DAY } from "./config"
import type { Generation } from "@/db/schema/generations"

type Send = JobCtx["send"]

async function enqueue(g: Generation, send: Send) {
  try {
    await send(
      generationJobName(g.kind),
      { generationId: g.id },
      { singletonKey: g.id }
    )
  } catch (err) {
    await failAndRelease(g.id, "Could not queue the drop.")
    throw err
  }
}

export function scheduledDue(dropsPerDay: number, now = new Date()) {
  if (dropsPerDay <= 0) return 0
  return Math.min(
    dropsPerDay,
    Math.floor((dropsPerDay * now.getUTCHours()) / 24) + 1
  )
}

/** One scheduler tick. */
export async function runDropSchedule(ctx: { send: Send; log: JobCtx["log"] }) {
  const rows = await db
    .select({ launcher: schema.characters.launcher })
    .from(schema.characters)
    .where(
      or(
        eq(schema.characters.status, "launched"),
        isNotNull(schema.characters.vaultAddress)
      )
    )
  let made = 0
  for (const { launcher } of rows) {
    try {
      const s = await getStudioStatus(launcher, null)
      if (!s?.day || s.day.dropsPerDay === 0) continue
      const scheduledToday = s.spent.dropsCount - s.spent.manualDrops
      const due = scheduledDue(s.day.dropsPerDay)
      if (scheduledToday >= due) continue
      const slot = scheduledToday // 0-based slot of the day
      const kind =
        slot >= s.day.dropsPerDay - s.day.videosPerDay ? "video" : "image"
      const g = await createDropGeneration({
        launcher,
        kind,
        tier: DROP_TIER,
        manual: false,
      })
      await enqueue(g, ctx.send)
      made++
      ctx.log(
        `[studio] drop ${g.id} (${kind}, slot ${slot + 1}/${s.day.dropsPerDay}) for ${s.character.symbol}`
      )
    } catch (err) {
      if (err instanceof BudgetError || err instanceof GenerationInputError) {
        ctx.log(`[studio] no drop for ${launcher}: ${err.message}`)
        continue
      }
      ctx.log(
        `[studio] drop for ${launcher} failed:`,
        err instanceof Error ? err.message : err
      )
    }
  }
  return made
}

/** "Run a drop now" (creator of the character, or an admin). */
export async function runDropNow(opts: {
  launcher: Address
  user: Address
  kind: "image" | "video"
  mock?: boolean
  send: Send
}) {
  const s = await getStudioStatus(opts.launcher, opts.user)
  if (!s) throw httpError(404, "Character not found")
  const admin = isAdmin(opts.user)
  const creator = normAddress(s.character.creator) === normAddress(opts.user)
  if (!admin && !creator)
    throw httpError(403, "Only the creator or an admin can run a drop")
  if (!admin && s.spent.manualDrops >= MAX_MANUAL_DROPS_PER_DAY)
    throw httpError(
      429,
      `You already ran ${MAX_MANUAL_DROPS_PER_DAY} drops by hand today. The schedule keeps going.`
    )
  try {
    const g = await createDropGeneration({
      launcher: opts.launcher,
      kind: opts.kind,
      tier: DROP_TIER,
      manual: true,
      by: opts.user,
      mock: opts.mock,
    })
    await enqueue(g, opts.send)
    return g
  } catch (err) {
    if (err instanceof BudgetError || err instanceof GenerationInputError)
      throw httpError(400, err.message)
    throw err
  }
}
