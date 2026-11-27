// Server functions for missions, the creator dashboard and admin. Owner: agent E.
// Heavy server-only logic lives in the sibling *.server.ts files.
import { queryOptions } from "@tanstack/react-query"
import { createServerFn } from "@tanstack/react-start"
import { getRequest } from "@tanstack/react-start/server"
import { z } from "zod"
import { zAmount } from "@/lib/amount"
import { getSessionUser, requireAdmin, requireUser } from "@/server/auth"
import {
  addr,
  adminOverrideDq,
  adminQueue,
  adminSnapshot,
  adminVaults,
  creatorDashboard,
  disqualify,
  getMissionDetail,
  getVaultByLauncher,
  listMissions,
  missionCounts,
  myGenerations,
  prepareJoin,
  setManualMetrics,
  settleMission,
  undoDisqualify, assertVaultCreator
} from "./missions.server"
import { missionMetadataSchema, storeMissionMetadata } from "./metadata.server"
import { getLinkedX, oauthLinker, tweetLinker, unlinkBlockers, unlinkXAccount } from "./x-link.server"
import { xReaderKind } from "./x-provider.server"

const zAddr = z.string().regex(/^0x[0-9a-fA-F]{40}$/, "invalid address")
const zMissionId = z.string().regex(/^\d{1,10}$/)
const zMissionRef = z.object({ vault: zAddr, missionId: zMissionId })

// ── public reads ────────────────────────────────────────────────────────────────────────

const zFilter = z.enum(["live", "open", "awaiting", "settled", "all"])

export const listMissionsFn = createServerFn({ method: "GET" })
  .validator(z.object({ filter: zFilter.default("live") }))
  .handler(async ({ data }) => ({ missions: await listMissions(data.filter), counts: await missionCounts() }))

export const missionsListQuery = (filter: z.infer<typeof zFilter> = "live") =>
  queryOptions({
    queryKey: ["missions", "list", filter],
    queryFn: () => listMissionsFn({ data: { filter } }),
    refetchInterval: 15_000,
  })

export const getMissionFn = createServerFn({ method: "GET" })
  .validator(zMissionRef)
  .handler(async ({ data }) => getMissionDetail(addr(data.vault), BigInt(data.missionId)))

export const missionQuery = (vault: string, missionId: string) =>
  queryOptions({
    queryKey: ["missions", "detail", vault.toLowerCase(), missionId],
    queryFn: () => getMissionFn({ data: { vault, missionId } }),
    refetchInterval: 10_000,
  })

export const getCharacterMissionsFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddr }))
  .handler(async ({ data }) => getVaultByLauncher(addr(data.launcher)))

export const characterMissionsQuery = (launcher: string) =>
  queryOptions({
    queryKey: ["missions", "character", launcher.toLowerCase()],
    queryFn: () => getCharacterMissionsFn({ data: { launcher } }),
    refetchInterval: 15_000,
  })

// ── X account linking ───────────────────────────────────────────────────────────────────

export const getMyXFn = createServerFn({ method: "GET" }).handler(async () => {
  const user = await getSessionUser()
  const linked = user ? await getLinkedX(user.address) : null
  const blockers = user && linked ? await unlinkBlockers(user.address, linked.xId) : []
  return {
    signedIn: !!user,
    /** Missions that keep the X link in place until they settle (Unlink is disabled while non-empty). */
    unlinkBlockedBy: blockers.map((b) => ({
      vault: b.vault,
      missionId: b.missionId.toString(),
      title: b.title || `Mission #${b.missionId}`,
      deadline: b.deadline.toISOString(),
    })),
    linked: linked
      ? { xId: linked.xId, xHandle: linked.xHandle, method: linked.method, source: linked.source, linkedAt: linked.linkedAt.toISOString() }
      : null,
    oauthAvailable: oauthLinker.available(),
    xMode: xReaderKind(),
  }
})

export const myXQuery = queryOptions({ queryKey: ["missions", "my-x"], queryFn: () => getMyXFn() })

// Linking by posting a code exists only for the local dev stub (no real X calls). On a real
// X reader the only way to link is Sign in with X.
function requireDevStubLinking() {
  if (xReaderKind() !== "dev_stub") throw new Error("Link your account with Sign in with X.")
}

export const startTweetLinkFn = createServerFn({ method: "POST" }).handler(async () => {
  requireDevStubLinking()
  const user = await requireUser()
  const r = await tweetLinker.start(user.address)
  return { code: r.code, expiresAt: r.expiresAt.toISOString() }
})

export const verifyTweetLinkFn = createServerFn({ method: "POST" })
  .validator(z.object({ tweetUrl: z.string().max(300) }))
  .handler(async ({ data }) => {
    requireDevStubLinking()
    const user = await requireUser()
    return tweetLinker.verify(user.address, data.tweetUrl)
  })

export const startOauthLinkFn = createServerFn({ method: "POST" })
  .validator(z.object({ returnTo: z.string().max(300).optional() }))
  .handler(async ({ data }) => {
    const user = await requireUser()
    const req = getRequest()
    const url = new URL(req.url)
    const host = req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host
    const proto = req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "")
    return { url: await oauthLinker.start(user.address, `${proto}://${host}`, data.returnTo) }
  })

export const unlinkXFn = createServerFn({ method: "POST" }).handler(async () => {
  const user = await requireUser()
  await unlinkXAccount(user.address)
  return { ok: true }
})

// ── joining ─────────────────────────────────────────────────────────────────────────────

export const prepareJoinFn = createServerFn({ method: "POST" })
  .validator(zMissionRef.extend({ tweetUrl: z.string().max(300), generationId: z.uuid().nullish() }))
  .handler(async ({ data }) => {
    const user = await requireUser()
    return prepareJoin(user, {
      vault: addr(data.vault),
      missionId: BigInt(data.missionId),
      tweetUrl: data.tweetUrl,
      generationId: data.generationId,
    })
  })

export const myGenerationsFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddr }))
  .handler(async ({ data }) => {
    const user = await getSessionUser()
    return user ? myGenerations(user, addr(data.launcher)) : []
  })

export const myGenerationsQuery = (launcher: string) =>
  queryOptions({
    queryKey: ["missions", "my-generations", launcher.toLowerCase()],
    queryFn: () => myGenerationsFn({ data: { launcher } }),
  })

// ── creator ─────────────────────────────────────────────────────────────────────────────

export const creatorDashboardFn = createServerFn({ method: "GET" }).handler(async () => {
  const user = await requireUser()
  return creatorDashboard(user)
})

export const creatorDashboardQuery = queryOptions({
  queryKey: ["missions", "creator"],
  queryFn: () => creatorDashboardFn(),
  refetchInterval: 15_000,
})

export const createMissionMetadataFn = createServerFn({ method: "POST" })
  .validator(missionMetadataSchema.extend({ vault: zAddr }))
  .handler(async ({ data }) => {
    const user = await requireUser()
    const vault = addr(data.vault)
    await assertVaultCreator(vault, user)
    const { vault: _v, ...meta } = data
    return { uri: await storeMissionMetadata({ ...meta, vault }) }
  })

export const disqualifyFn = createServerFn({ method: "POST" })
  .validator(zMissionRef.extend({ account: zAddr, reason: z.string().trim().min(3).max(280) }))
  .handler(async ({ data }) => {
    const user = await requireUser()
    await disqualify(user, {
      vault: addr(data.vault),
      missionId: BigInt(data.missionId),
      account: addr(data.account),
      reason: data.reason,
    })
    return { ok: true }
  })

export const undoDisqualifyFn = createServerFn({ method: "POST" })
  .validator(zMissionRef.extend({ account: zAddr }))
  .handler(async ({ data }) => {
    const user = await requireUser()
    await undoDisqualify(user, { vault: addr(data.vault), missionId: BigInt(data.missionId), account: addr(data.account) })
    return { ok: true }
  })

// ── admin ───────────────────────────────────────────────────────────────────────────────

export const adminQueueFn = createServerFn({ method: "GET" }).handler(async () => {
  await requireAdmin()
  return adminQueue()
})

export const adminQueueQuery = queryOptions({
  queryKey: ["missions", "admin"],
  queryFn: () => adminQueueFn(),
  refetchInterval: 15_000,
  retry: (n, e) => n < 2 && !/admins only|sign in/i.test(e.message),
})

export const adminVaultsFn = createServerFn({ method: "GET" }).handler(async () => {
  await requireAdmin()
  return adminVaults()
})

export const adminVaultsQuery = queryOptions({
  queryKey: ["missions", "admin-vaults"],
  queryFn: () => adminVaultsFn(),
  refetchInterval: 30_000,
  retry: (n, e) => n < 2 && !/admins only|sign in/i.test(e.message),
})

const zMetric = z.number().int().min(0).max(1e12).nullable()

export const setManualMetricsFn = createServerFn({ method: "POST" })
  .validator(zMissionRef.extend({ account: zAddr, views: zMetric, likes: zMetric, reposts: zMetric, replies: zMetric }))
  .handler(async ({ data }) => {
    await requireAdmin()
    await setManualMetrics({
      ...data,
      vault: addr(data.vault),
      missionId: BigInt(data.missionId),
      account: addr(data.account),
    })
    return { ok: true }
  })

export const adminSnapshotFn = createServerFn({ method: "POST" })
  .validator(zMissionRef)
  .handler(async ({ data }) => {
    await requireAdmin()
    return adminSnapshot(addr(data.vault), BigInt(data.missionId))
  })

export const adminOverrideDqFn = createServerFn({ method: "POST" })
  .validator(zMissionRef.extend({ account: zAddr, override: z.boolean() }))
  .handler(async ({ data }) => {
    const user = await requireAdmin()
    await adminOverrideDq(user, {
      vault: addr(data.vault),
      missionId: BigInt(data.missionId),
      account: addr(data.account),
      override: data.override,
    })
    return { ok: true }
  })

export const settleMissionFn = createServerFn({ method: "POST" })
  .validator(
    zMissionRef.extend({
      winners: z.array(z.object({ account: zAddr, quote: zAmount, tokens: zAmount })).max(500),
    })
  )
  .handler(async ({ data }) => {
    await requireAdmin()
    return settleMission({
      vault: addr(data.vault),
      missionId: BigInt(data.missionId),
      winners: data.winners.map((w) => ({ account: addr(w.account), quote: w.quote, tokens: w.tokens })),
    })
  })
