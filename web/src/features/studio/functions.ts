// Server functions + query options for the generation studio. Owner: agent S.
// Heavy server-only logic lives in the sibling *.server.ts files.
import { queryOptions } from "@tanstack/react-query"
import { createServerFn } from "@tanstack/react-start"
import type { Address } from "viem"
import { z } from "zod"
import { adminMiddleware, authMiddleware } from "@/server/middleware"
import { getSessionUser, httpError, isAdmin } from "@/server/auth"
import { sendJob } from "@/server/jobs"
import { db, schema } from "@/db/client"
import { toWire } from "@/lib/amount"
import { desc, eq } from "drizzle-orm"
import {
  ASPECT_RATIOS,
  IMAGE_TIER_KEYS,
  MAX_DIRECTION_LENGTH,
  MAX_PROMPT_LENGTH,
  MAX_REFERENCES,
  MIN_REFERENCES,
  type ImageTier,
} from "./config"
import {
  createGeneration,
  failAndRelease,
  generationJobName,
  GenerationInputError,
} from "./generation.server"
import { BudgetError, getStudioStatus } from "./budget.server"
import { runDropNow } from "./drops.server"
import { settleStudio } from "./settle.server"
import {
  getGenerationByShareCode,
  getGenerationsByIds,
  getStudioCharacter,
  listDrops,
  listGenerations,
  listPublicGenerations,
  listStudioCharacters,
  openMissionsFor,
} from "./queries.server"
import type {
  DropFeed,
  GenerationDto,
  StudioCharacter,
  StudioDrawDto,
  StudioStatusDto,
} from "./types"

const zAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "invalid address")
  .transform((a) => a.toLowerCase() as Address)

// ------------------------------------------------------------------ characters

export const listStudioCharactersFn = createServerFn({ method: "GET" })
  .validator(z.object({ q: z.string().max(80).optional() }))
  .handler(async ({ data }): Promise<Array<StudioCharacter>> =>
    listStudioCharacters(data.q)
  )

export const studioCharactersQuery = (q?: string) =>
  queryOptions({
    queryKey: ["studio", "characters", q ?? ""],
    queryFn: () => listStudioCharactersFn({ data: { q } }),
    staleTime: 15_000,
  })

export const getStudioCharacterFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddress }))
  .handler(async ({ data }): Promise<StudioCharacter | null> =>
    getStudioCharacter(data.launcher)
  )

export const studioCharacterQuery = (launcher: string | undefined) =>
  queryOptions({
    queryKey: ["studio", "character", launcher?.toLowerCase() ?? ""],
    queryFn: () =>
      launcher && /^0x[0-9a-fA-F]{40}$/.test(launcher)
        ? getStudioCharacterFn({ data: { launcher } })
        : Promise.resolve(null),
    staleTime: 15_000,
  })

// ------------------------------------------------------------------ generations

export const createGenerationFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      launcher: zAddress,
      variantIds: z
        .array(z.number().int().positive())
        .min(MIN_REFERENCES)
        .max(MAX_REFERENCES),
      prompt: z
        .string()
        .trim()
        .min(3, "Describe the scene")
        .max(MAX_PROMPT_LENGTH),
      kind: z.enum(["image", "video"]),
      aspectRatio: z.enum(ASPECT_RATIOS),
      tier: z
        .enum(IMAGE_TIER_KEYS as [ImageTier, ...Array<ImageTier>])
        .default("fast"),
      /** Dev only: use the free mock provider (ignored in production). */
      mock: z.boolean().optional(),
    })
  )
  .handler(async ({ data, context }): Promise<GenerationDto> => {
    let g
    try {
      g = await createGeneration({ ...data, user: context.user.address })
    } catch (err) {
      if (err instanceof BudgetError)
        throw httpError(err.code === "unavailable" ? 503 : 403, err.message)
      if (err instanceof GenerationInputError) throw httpError(400, err.message)
      throw err
    }
    try {
      await sendJob(
        generationJobName(g.kind),
        { generationId: g.id },
        { singletonKey: g.id }
      )
    } catch (err) {
      console.error("[studio] enqueue failed", err)
      await failAndRelease(g.id, "Could not queue the generation.")
      throw httpError(
        503,
        "The studio queue is unavailable. Nothing was spent."
      )
    }
    const [dto] = await getGenerationsByIds(context.user.address, [g.id])
    return dto
  })

const zGenFilter = z.object({
  kind: z.enum(["image", "video"]).optional(),
  launcher: zAddress.optional(),
  status: z.enum(["active", "succeeded", "failed"]).optional(),
  before: z.string().datetime().optional(),
})
export type GenerationFilterInput = z.input<typeof zGenFilter>

export const listMyGenerationsFn = createServerFn({ method: "GET" })
  .middleware([authMiddleware])
  .validator(zGenFilter)
  .handler(async ({ data, context }) =>
    listGenerations({ ...data, user: context.user.address, limit: 24 })
  )

export const myGenerationsQuery = (f: GenerationFilterInput) =>
  queryOptions({
    queryKey: [
      "studio",
      "mine",
      f.kind ?? "",
      f.launcher ?? "",
      f.status ?? "",
    ],
    queryFn: () => listMyGenerationsFn({ data: f }),
    staleTime: 3_000,
    // Poll while anything is still rendering.
    refetchInterval: (q) =>
      q.state.data?.items.some(
        (g) => g.status === "queued" || g.status === "running"
      )
        ? 2_500
        : false,
  })

export const listCharacterGalleryFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      launcher: zAddress,
      kind: z.enum(["image", "video"]).optional(),
      source: z.enum(["user", "drop"]).optional(),
      before: z.string().datetime().optional(),
    })
  )
  .handler(async ({ data }) => listPublicGenerations({ ...data, limit: 24 }))

export const characterGalleryQuery = (
  launcher: string,
  kind?: "image" | "video"
) =>
  queryOptions({
    queryKey: ["studio", "gallery", launcher.toLowerCase(), kind ?? ""],
    queryFn: () => listCharacterGalleryFn({ data: { launcher, kind } }),
    staleTime: 10_000,
  })

/** Latest public generations across all characters (home "Fresh from the studio" strip). */
export const listRecentGenerationsFn = createServerFn({
  method: "GET",
}).handler(async () => listPublicGenerations({ limit: 12 }))

export const recentGenerationsQuery = queryOptions({
  queryKey: ["studio", "recent"],
  queryFn: () => listRecentGenerationsFn(),
  staleTime: 30_000,
})

export const getGenerationFn = createServerFn({ method: "GET" })
  .validator(z.object({ code: z.string().regex(/^[a-z0-9]{4,16}$/) }))
  .handler(async ({ data }): Promise<GenerationDto | null> =>
    getGenerationByShareCode(data.code)
  )

export const generationQuery = (code: string) =>
  queryOptions({
    queryKey: ["studio", "generation", code],
    queryFn: () => getGenerationFn({ data: { code } }),
    staleTime: 5_000,
    refetchInterval: (q) => {
      const s = q.state.data?.status
      return s === "queued" || s === "running" ? 2_500 : false
    },
  })

// ------------------------------------------------------------------ studio budget + access

function blockFor(
  s: NonNullable<Awaited<ReturnType<typeof getStudioStatus>>>
): { block: StudioStatusDto["block"]; message: string | null } {
  const c = s.character
  if (!c.vault)
    return {
      block: "not_launched",
      message: `${c.name} has not launched yet. The studio opens at launch, funded by 10% of the raise.`,
    }
  if (!s.me)
    return { block: "signed_out", message: "Sign in to prompt the studio." }
  if (!s.me.eligibility.role)
    return {
      block: "not_eligible",
      message: `Only ${c.name}'s creator, backers and holders of at least 100,000 $${c.symbol} can prompt the studio. Everyone can post the daily drops.`,
    }
  if (s.me.remaining === 0n)
    return {
      block: "allowance",
      message: `You have used today's allowance for ${c.name}. It resets at 00:00 UTC.`,
    }
  if (s.day && s.spent.community >= s.day.communityCap)
    return {
      block: "community_cap",
      message: `Today's community budget for ${c.name} is used up. It resets at 00:00 UTC.`,
    }
  if (s.day && s.day.available === 0n)
    return {
      block: "budget",
      message: `${c.name}'s studio budget is empty. It refills from trading tax, or anyone can top it up.`,
    }
  return { block: null, message: null }
}

export const getStudioStatusFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddress }))
  .handler(async ({ data }): Promise<StudioStatusDto | null> => {
    const user = await getSessionUser()
    const s = await getStudioStatus(data.launcher, user?.address ?? null)
    if (!s) return null
    const c = s.character
    const isCreator =
      !!user && user.address.toLowerCase() === c.creator.toLowerCase()
    let direction: string | null = null
    if (isCreator || (user && isAdmin(user.address))) {
      const [row] = await db
        .select({ d: schema.studioSettings.direction })
        .from(schema.studioSettings)
        .where(eq(schema.studioSettings.launcher, c.launcher))
      direction = row?.d ?? ""
    }
    const { block, message } = blockFor(s)
    return {
      launcher: c.launcher,
      name: c.name,
      symbol: c.symbol,
      launched: !!c.vault,
      vault: c.vault,
      token: c.token,
      creator: c.creator,
      budget: {
        funded: s.onchain ? toWire(s.onchain.funded) : null,
        drawn: s.onchain ? toWire(s.onchain.drawn) : null,
        onchain: s.onchain ? toWire(s.onchain.budget) : null,
        undrawn: toWire(s.undrawn),
        available: toWire(s.day?.available ?? 0n),
      },
      today: s.day
        ? {
            dailyCap: toWire(s.day.dailyCap),
            dropCap: toWire(s.day.dropCap),
            communityCap: toWire(s.day.communityCap),
            dropSpent: toWire(s.spent.drops),
            communitySpent: toWire(s.spent.community),
            dropsPerDay: s.day.dropsPerDay,
            videosPerDay: s.day.videosPerDay,
            dropsToday: s.spent.dropsCount,
            resetsAt: s.day.resetsAt.toISOString(),
          }
        : null,
      me: s.me
        ? {
            address: s.me.address,
            isAdmin: s.me.isAdmin,
            isCreator,
            role: s.me.eligibility.role,
            tokenBalance:
              s.me.eligibility.tokenBalance === null
                ? null
                : toWire(s.me.eligibility.tokenBalance),
            allowance: toWire(s.me.allowance),
            usedToday: toWire(s.spent.mine),
            remaining: toWire(s.me.remaining),
          }
        : null,
      block,
      blockMessage: message,
      direction,
    }
  })

export const studioStatusQuery = (launcher: string | undefined) =>
  queryOptions({
    queryKey: ["studio", "status", launcher?.toLowerCase() ?? ""],
    queryFn: () =>
      launcher && /^0x[0-9a-fA-F]{40}$/.test(launcher)
        ? getStudioStatusFn({ data: { launcher } })
        : Promise.resolve(null),
    staleTime: 5_000,
    refetchInterval: 30_000,
  })

// ------------------------------------------------------------------ drops

export const listDropsFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      launcher: zAddress.optional(),
      before: z.string().datetime().optional(),
      limit: z.number().int().min(1).max(24).optional(),
    })
  )
  .handler(async ({ data }): Promise<DropFeed> =>
    listDrops({ ...data, limit: data.limit ?? 12 })
  )

export const dropsQuery = (launcher?: string, limit = 12) =>
  queryOptions({
    queryKey: ["studio", "drops", launcher?.toLowerCase() ?? "", limit],
    queryFn: () => listDropsFn({ data: { launcher, limit } }),
    staleTime: 10_000,
    refetchInterval: 30_000,
  })

/** Drops (and own generations) still rendering for a character, for "Run a drop now" feedback. */
export const listPendingDropsFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddress }))
  .handler(async ({ data }) => {
    const page = await listGenerations({
      launcher: data.launcher,
      source: "drop",
      status: "active",
      limit: 6,
    })
    return page.items
  })

export const pendingDropsQuery = (launcher: string) =>
  queryOptions({
    queryKey: ["studio", "drops-pending", launcher.toLowerCase()],
    queryFn: () => listPendingDropsFn({ data: { launcher } }),
    staleTime: 2_000,
    refetchInterval: (q) => (q.state.data?.length ? 2_500 : 15_000),
  })

export const runDropNowFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      launcher: zAddress,
      kind: z.enum(["image", "video"]).default("image"),
      /** Dev only: free mock provider + mock director. */
      mock: z.boolean().optional(),
    })
  )
  .handler(async ({ data, context }): Promise<GenerationDto> => {
    const g = await runDropNow({
      launcher: data.launcher,
      user: context.user.address,
      kind: data.kind,
      mock: data.mock,
      send: (name, payload, options) => sendJob(name, payload, options),
    })
    const dto = await getGenerationByShareCode(g.shareCode)
    return dto!
  })

export const setStudioDirectionFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(
    z.object({
      launcher: zAddress,
      direction: z.string().trim().max(MAX_DIRECTION_LENGTH),
    })
  )
  .handler(async ({ data, context }) => {
    const [c] = await db
      .select({ creator: schema.characters.creator })
      .from(schema.characters)
      .where(eq(schema.characters.launcher, data.launcher))
    if (!c) throw httpError(404, "Character not found")
    if (
      c.creator.toLowerCase() !== context.user.address.toLowerCase() &&
      !isAdmin(context.user.address)
    )
      throw httpError(403, "Only the creator can set the studio direction")
    await db
      .insert(schema.studioSettings)
      .values({
        launcher: data.launcher,
        direction: data.direction,
        updatedBy: context.user.address,
      })
      .onConflictDoUpdate({
        target: schema.studioSettings.launcher,
        set: {
          direction: data.direction,
          updatedBy: context.user.address,
          updatedAt: new Date(),
        },
      })
    return { ok: true }
  })

// ------------------------------------------------------------------ settlement

export const listStudioDrawsFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddress }))
  .handler(async ({ data }): Promise<Array<StudioDrawDto>> => {
    const rows = await db
      .select()
      .from(schema.studioDraws)
      .where(eq(schema.studioDraws.launcher, data.launcher))
      .orderBy(desc(schema.studioDraws.createdAt))
      .limit(10)
    return rows.map((d) => ({
      id: d.id,
      amount: toWire(d.amount),
      status: d.status,
      txHash: d.txHash,
      generationCount: d.generationCount,
      error: d.error,
      createdAt: d.createdAt.toISOString(),
      confirmedAt: d.confirmedAt?.toISOString() ?? null,
    }))
  })

export const studioDrawsQuery = (launcher: string) =>
  queryOptions({
    queryKey: ["studio", "draws", launcher.toLowerCase()],
    queryFn: () => listStudioDrawsFn({ data: { launcher } }),
    staleTime: 5_000,
  })

/** Admin: draw confirmed undrawn spend now (any amount above zero), one or all characters. */
export const settleStudioNowFn = createServerFn({ method: "POST" })
  .middleware([adminMiddleware])
  .validator(z.object({ launcher: zAddress.optional() }))
  .handler(async ({ data }) => {
    const r = await settleStudio({
      launcher: data.launcher,
      minAmount: 1n,
      trigger: "admin",
      log: (...a) => console.log("[studio:settle-now]", ...a),
    })
    if (r.skipped)
      throw httpError(
        409,
        "A settle is already running. Try again in a moment."
      )
    return r
  })

/** Open missions of a character (drop cards: "Submit to a mission"). */
export const listOpenMissionsFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddress }))
  .handler(
    async ({ data }) =>
      (await openMissionsFor([data.launcher]))[data.launcher] ?? []
  )

export const openMissionsQuery = (launcher: string) =>
  queryOptions({
    queryKey: ["studio", "open-missions", launcher.toLowerCase()],
    queryFn: () => listOpenMissionsFn({ data: { launcher } }),
    staleTime: 30_000,
  })
