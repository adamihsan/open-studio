// Owner: agent E. Metrics snapshots for mission entries (used by the worker job and the admin page).
import "@tanstack/react-start/server-only"
import { and, eq, inArray } from "drizzle-orm"
import type { Address } from "viem"
import type { Db } from "@/db/client"
import { schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import { serverEnv } from "@/server/env"
import { requireXReader } from "./x-provider.server"

/** Job that takes an entry's first metrics snapshot as soon as its Joined event is indexed. */
export const SNAPSHOT_ENTRY_JOB = "missions.snapshot-entry"

/** Poll interval for open missions (X_METRICS_POLL_MINUTES, default 15). */
export function metricsPollMinutes(): number {
  return serverEnv().X_METRICS_POLL_MINUTES
}

/**
 * Reads current metrics for every entry of a mission and stores them (entries + snapshot rows).
 * Entries with manual metrics keep them unless `overwriteManual`. Returns counts.
 */
export async function snapshotMission(
  db: Db,
  vault: Address,
  missionId: bigint,
  opts: {
    final?: boolean
    overwriteManual?: boolean
    /** Only these entries (a first snapshot on join); leaves the mission's poll clock alone. */
    accounts?: Array<Address>
  } = {}
) {
  const reader = requireXReader()
  const v = normAddress(vault)
  const only = opts.accounts?.map(normAddress)
  const entries = await db
    .select()
    .from(schema.missionEntries)
    .where(
      and(
        eq(schema.missionEntries.vault, v),
        eq(schema.missionEntries.missionId, missionId),
        only ? inArray(schema.missionEntries.account, only) : undefined
      )
    )
  const tweets = entries.length
    ? await reader.getTweets(entries.map((e) => ({ id: e.tweetId, handle: e.xHandle })))
    : new Map()
  const now = new Date()
  let updated = 0
  let unavailable = 0
  for (const e of entries) {
    const t = tweets.get(e.tweetId) ?? null
    const keepManual = e.metricsSource === "manual" && !opts.overwriteManual
    await db.insert(schema.missionMetricSnapshots).values({
      vault: v,
      missionId,
      account: e.account,
      tweetId: e.tweetId,
      available: !!t,
      views: t?.metrics.views ?? null,
      likes: t?.metrics.likes ?? null,
      reposts: t?.metrics.reposts ?? null,
      replies: t?.metrics.replies ?? null,
      source: reader.kind,
      isFinal: !!opts.final,
      takenAt: now,
    })
    if (!t) unavailable++
    if (keepManual) continue
    await db
      .update(schema.missionEntries)
      .set(
        t
          ? { ...t.metrics, metricsSource: reader.kind, metricsAt: now, unavailable: false }
          : { unavailable: true, metricsAt: now }
      )
      .where(
        and(
          eq(schema.missionEntries.vault, v),
          eq(schema.missionEntries.missionId, missionId),
          eq(schema.missionEntries.account, e.account)
        )
      )
    updated++
  }
  if (only) return { entries: entries.length, updated, unavailable, source: reader.kind }
  await db
    .update(schema.missions)
    .set({ metricsPolledAt: now, ...(opts.final ? { finalSnapshotAt: now } : {}) })
    .where(and(eq(schema.missions.vault, v), eq(schema.missions.missionId, missionId)))
  return { entries: entries.length, updated, unavailable, source: reader.kind }
}
