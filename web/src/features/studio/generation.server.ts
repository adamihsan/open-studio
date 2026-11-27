/**
 * Generation pipeline (server-only), shared by the web server fns (create + reserve) and the
 * worker jobs (direct, run, poll, finish, release).
 *
 * Funding: the USD cost is reserved from the character's studio budget when the row is
 * created (see budget.server.ts), finalised on success (per-step provider cost, else the list
 * price; never above the reservation) and released on failure. Confirmed spend is drawn
 * on-chain in batches by settle.server.ts.
 *
 * Lifecycle:  create (lock + checks + insert, one tx) -> job claims a lease -> [drops: LLM
 *             director] -> provider call(s) -> store output -> succeed | fail (release). Both
 *             terminal transitions are guarded by the row status, so replays are no-ops.
 */
import "@tanstack/react-start/server-only"
import { randomBytes, randomUUID } from "node:crypto"
import { and, eq, inArray, isNull, lt, or, sql } from "drizzle-orm"
import type { Address } from "viem"
import { db, schema, type DbOrTx } from "@/db/client"
import { normAddress } from "@/db/columns"
import type {
  Generation,
  GenerationProviderCost,
  GenerationReference,
} from "@/db/schema/generations"
import { readLocalMedia, storage } from "@/lib/storage"
import { serverEnv } from "@/server/env"
import {
  activeProviderName,
  getProvider,
  loadReferenceAsDataUrl,
  ProviderError,
  type ProviderName,
  type VideoJob,
} from "./provider.server"
import {
  assertCanSpend,
  BudgetError,
  getCharacterChain,
  getEligibility,
  lockCharacter,
  readOnchainStudio,
} from "./budget.server"
import { directDrop } from "./director.server"
import {
  DIRECTOR_CONFIG,
  GENERATION_TIMEOUT_MINUTES,
  generationPrice,
  IMAGE_TIERS,
  usdFromNumber,
  VIDEO_ASPECT_RATIOS,
  VIDEO_CONFIG,
  type AspectRatio,
  type ImageTier,
} from "./config"

export const GEN_IMAGE_JOB = "generation.image"
export const GEN_VIDEO_JOB = "generation.video"
export const GEN_VIDEO_POLL_JOB = "generation.video.poll"
export const GEN_SWEEP_JOB = "generation.sweep"

/** Provider attempts per generation step before failing + releasing. */
export const MAX_ATTEMPTS = 3
const LEASE_MS = 10 * 60 * 1000

const { generations, characters, characterVariants } = schema

export interface JobCtx {
  send: (
    name: string,
    data: object,
    options?: {
      startAfter?: number
      singletonKey?: string
      retryLimit?: number
    }
  ) => Promise<string | null>
  log: (...args: Array<unknown>) => void
}

// ------------------------------------------------------------------ create

function shareCode(): string {
  const alphabet = "abcdefghijkmnpqrstuvwxyz23456789"
  const bytes = randomBytes(8)
  let s = ""
  for (const b of bytes) s += alphabet[b % alphabet.length]
  return s
}

export class GenerationInputError extends Error {}

export interface CreateGenerationInput {
  user: Address
  launcher: Address
  variantIds: Array<number>
  prompt: string
  kind: "image" | "video"
  aspectRatio: AspectRatio
  tier: ImageTier
  /** Dev only (ignored in production): force the mock provider. */
  mock?: boolean
}

async function loadReferences(launcher: Address, variantIds?: Array<number>) {
  const rows = await db
    .select()
    .from(characterVariants)
    .where(
      and(
        eq(characterVariants.launcher, launcher),
        variantIds ? inArray(characterVariants.id, variantIds) : undefined
      )
    )
    .orderBy(characterVariants.sortOrder, characterVariants.id)
  return rows
}

async function insertRow(
  tx: DbOrTx,
  values: Omit<typeof generations.$inferInsert, "shareCode">
): Promise<Generation> {
  for (let i = 0; ; i++) {
    try {
      const [row] = await tx.transaction(async (sp) =>
        sp
          .insert(generations)
          .values({ ...values, shareCode: shareCode() })
          .returning()
      )
      return row
    } catch (err) {
      // Share-code collision (very unlikely): retry with a new code.
      if (
        i < 3 &&
        String(
          (err as { cause?: { code?: string } }).cause?.code ??
            (err as { code?: string }).code
        ) === "23505"
      )
        continue
      throw err
    }
  }
}

/**
 * A signed-in user's generation: checks eligibility (creator / backer / holder), the user's
 * daily allowance, the character's community cap and the budget, then reserves the cost and
 * inserts the row in one locked transaction. Does not enqueue.
 */
export async function createGeneration(
  input: CreateGenerationInput
): Promise<Generation> {
  const launcher = normAddress(input.launcher)
  const c = await getCharacterChain(launcher)
  if (!c) throw new GenerationInputError("Character not found")
  if (!c.vault)
    throw new BudgetError(
      `${c.name} has not launched yet. The studio opens at launch, funded by 10% of the raise.`,
      "not_launched"
    )
  const variants = await loadReferences(launcher, input.variantIds)
  if (variants.length !== new Set(input.variantIds).size)
    throw new GenerationInputError("Pick reference images of this character")
  if (
    input.kind === "video" &&
    !VIDEO_ASPECT_RATIOS.includes(input.aspectRatio)
  )
    throw new GenerationInputError(
      `Video does not support ${input.aspectRatio}`
    )
  const eligibility = await getEligibility(c, input.user)
  if (!eligibility.role)
    throw new BudgetError(
      `Only ${c.name}'s creator, backers and holders of at least ${(100_000).toLocaleString("en-US")} $${c.symbol} can prompt the studio. Everyone can post the daily drops.`,
      "not_eligible"
    )
  let onchain
  try {
    onchain = await readOnchainStudio(c.vault)
  } catch {
    throw new BudgetError(
      "Could not read the studio budget on-chain. Try again shortly.",
      "unavailable"
    )
  }

  const references: Array<GenerationReference> = input.variantIds.map((id) => {
    const v = variants.find((x) => x.id === id)!
    return { variantId: v.id, label: v.label, mediaUrl: v.mediaUrl }
  })
  const cost = generationPrice(input.kind, input.tier)
  const provider: ProviderName =
    input.mock && !serverEnv().isProd ? "mock" : activeProviderName()

  return db.transaction(async (tx) => {
    await lockCharacter(tx, launcher)
    await assertCanSpend(tx, {
      c,
      onchainBudget: onchain.budget,
      cost,
      source: "user",
      user: { address: input.user, role: eligibility.role },
    })
    return insertRow(tx, {
      id: randomUUID(),
      userAddress: normAddress(input.user),
      source: "user",
      launcher,
      prompt: input.prompt,
      kind: input.kind,
      aspectRatio: input.aspectRatio,
      tier: input.tier,
      references,
      cost,
      provider,
    })
  })
}

export interface CreateDropInput {
  launcher: Address
  kind: "image" | "video"
  tier: ImageTier
  /** Started by "Run a drop now" (creator/admin). */
  manual: boolean
  /** Who started it (manual drops), for the log. */
  by?: Address
  /** Dev only: force the mock provider. */
  mock?: boolean
}

/** Reserves and inserts a drop (stage "directing"; the director runs in the job). */
export async function createDropGeneration(
  input: CreateDropInput
): Promise<Generation> {
  const launcher = normAddress(input.launcher)
  const c = await getCharacterChain(launcher)
  if (!c) throw new GenerationInputError("Character not found")
  if (!c.vault)
    throw new BudgetError(`${c.name} has not launched yet.`, "not_launched")
  const variants = await loadReferences(launcher)
  if (!variants.length)
    throw new GenerationInputError(`${c.name} has no reference images.`)
  const cover = variants.find((v) => v.isCover)
  const ordered = cover
    ? [cover, ...variants.filter((v) => v.id !== cover.id)]
    : variants
  const references = ordered
    .slice(0, 3)
    .map((v) => ({ variantId: v.id, label: v.label, mediaUrl: v.mediaUrl }))
  const onchain = await readOnchainStudio(c.vault)
  const cost =
    generationPrice(input.kind, input.tier) +
    usdFromNumber(DIRECTOR_CONFIG.reserveUsd)
  const provider: ProviderName =
    input.mock && !serverEnv().isProd ? "mock" : activeProviderName()
  return db.transaction(async (tx) => {
    await lockCharacter(tx, launcher)
    await assertCanSpend(tx, {
      c,
      onchainBudget: onchain.budget,
      cost,
      source: "drop",
      ignoreDropCap: input.manual,
    })
    return insertRow(tx, {
      id: randomUUID(),
      userAddress: null,
      source: "drop",
      manual: input.manual,
      launcher,
      prompt: "",
      kind: input.kind,
      stage: "directing",
      aspectRatio: input.kind === "video" ? "9:16" : "4:5",
      tier: input.tier,
      references,
      cost,
      provider,
      params: input.by ? { startedBy: normAddress(input.by) } : {},
    })
  })
}

export function generationJobName(kind: "image" | "video") {
  return kind === "image" ? GEN_IMAGE_JOB : GEN_VIDEO_JOB
}

// ------------------------------------------------------------------ finish / fail

/** Marks failed and releases the reservation. Idempotent; no-op if already terminal. */
export async function failAndRelease(
  id: string,
  error: string,
  log?: JobCtx["log"]
) {
  const [g] = await db
    .update(generations)
    .set({
      status: "failed",
      error: error.slice(0, 500),
      completedAt: new Date(),
      lockedUntil: null,
    })
    .where(
      and(
        eq(generations.id, id),
        inArray(generations.status, ["queued", "running"])
      )
    )
    .returning({ id: generations.id })
  if (!g) return false
  log?.(`generation ${id} failed, reservation released: ${error}`)
  return true
}

/** Final spend: per-step reported cost, else the step's list price; capped at the reservation. */
function finalCost(g: Generation, costs: Array<GenerationProviderCost>) {
  const tier =
    IMAGE_TIERS[
      (g.tier as ImageTier) in IMAGE_TIERS ? (g.tier as ImageTier) : "fast"
    ]
  const listPrice: Record<GenerationProviderCost["step"], number> = {
    director: DIRECTOR_CONFIG.reserveUsd,
    image: tier.priceUsd,
    still: tier.priceUsd,
    video: VIDEO_CONFIG.priceUsd,
  }
  // The director only reports when it actually called a model (mock: no entry, no cost).
  const steps =
    g.kind === "video" ? (["still", "video"] as const) : (["image"] as const)
  let total = 0n
  for (const step of steps) {
    const reported = costs.filter((c) => c.step === step).at(-1)
    // The mock provider reports 0: charge the list price so local runs exercise the budget.
    const usdCost = g.provider === "mock" ? null : (reported?.costUsd ?? null)
    total += usdFromNumber(usdCost ?? listPrice[step])
  }
  for (const d of costs.filter((c) => c.step === "director"))
    total += usdFromNumber(d.costUsd ?? 0)
  return total < g.cost ? total : g.cost
}

async function succeed(
  id: string,
  patch: { outputUrl: string; outputContentType: string; model: string },
  log?: JobCtx["log"]
) {
  const [cur] = await db
    .select()
    .from(generations)
    .where(eq(generations.id, id))
  if (!cur) return false
  const cost = finalCost(cur, cur.providerCosts)
  const [g] = await db
    .update(generations)
    .set({
      ...patch,
      cost,
      status: "succeeded",
      stage: "done",
      error: null,
      completedAt: new Date(),
      lockedUntil: null,
    })
    .where(and(eq(generations.id, id), eq(generations.status, "running")))
    .returning({ id: generations.id })
  if (!g) return false
  log?.(`generation ${id} succeeded (${patch.model}), spend ${cost}`)
  return true
}

// ------------------------------------------------------------------ leases

/**
 * Claims the generation for this worker (status queued|running and no live lease).
 * `countAttempt` increments `attempts` (provider work), polls do not.
 */
async function claim(
  id: string,
  countAttempt: boolean
): Promise<Generation | null> {
  const [g] = await db
    .update(generations)
    .set({
      status: "running",
      lockedUntil: new Date(Date.now() + LEASE_MS),
      startedAt: sql`coalesce(${generations.startedAt}, now())`,
      ...(countAttempt ? { attempts: sql`${generations.attempts} + 1` } : {}),
    })
    .where(
      and(
        eq(generations.id, id),
        inArray(generations.status, ["queued", "running"]),
        or(
          isNull(generations.lockedUntil),
          lt(generations.lockedUntil, new Date())
        )
      )
    )
    .returning()
  return g ?? null
}

async function patchRow(
  id: string,
  patch: Partial<typeof generations.$inferInsert>
) {
  await db.update(generations).set(patch).where(eq(generations.id, id))
}

async function release(
  id: string,
  patch: Partial<typeof generations.$inferInsert> = {}
) {
  await patchRow(id, { ...patch, lockedUntil: null })
}

function errMessage(err: unknown) {
  if (err instanceof ProviderError) return err.userMessage
  return "Something went wrong while generating."
}

function errDetail(err: unknown) {
  return err instanceof Error ? err.message : String(err)
}

/**
 * Shared error policy for a provider step. Returns normally after failing + releasing;
 * throws (after releasing the lease) when the job should be retried by pg-boss.
 */
async function handleStepError(
  g: Generation,
  err: unknown,
  log: JobCtx["log"]
) {
  const retry = err instanceof ProviderError ? err.retry : "same"
  log(
    `generation ${g.id} attempt ${g.attempts} error (${retry}): ${errDetail(err)}`
  )
  if (retry !== "never" && g.attempts < MAX_ATTEMPTS) {
    await release(g.id, { error: `retrying: ${errMessage(err)}`.slice(0, 500) })
    throw err
  }
  await failAndRelease(g.id, errMessage(err), log)
}

// ------------------------------------------------------------------ prompts

function characterLine(name: string, n: number) {
  return n > 1
    ? `The main character is ${name}, shown in the ${n} reference images. Keep ${name}'s identity exactly: same face, proportions, colors, markings, outfit and art style as the references.`
    : `The main character is ${name}, shown in the reference image. Keep ${name}'s identity exactly: same face, proportions, colors, markings, outfit and art style as the reference.`
}

function imageModelFor(g: Generation): string {
  const tier =
    IMAGE_TIERS[
      (g.tier as ImageTier) in IMAGE_TIERS ? (g.tier as ImageTier) : "fast"
    ]
  return tier.models[
    Math.min(Math.max(g.attempts - 1, 0), tier.models.length - 1)
  ]
}

function imageQualityFor(g: Generation) {
  return IMAGE_TIERS[
    (g.tier as ImageTier) in IMAGE_TIERS ? (g.tier as ImageTier) : "fast"
  ].quality
}

async function characterName(launcher: Address) {
  const [c] = await db
    .select({ name: characters.name })
    .from(characters)
    .where(eq(characters.launcher, launcher))
  return c?.name ?? "the character"
}

function extFor(contentType: string) {
  return contentType === "image/svg+xml"
    ? "svg"
    : (contentType.split("/")[1]?.replace("jpeg", "jpg") ?? "bin")
}

// ------------------------------------------------------------------ drop director

/**
 * Drops: the LLM director writes the scene prompt + caption (once; a retried job reuses it).
 * Never fails the drop: a director error falls back to a template scene.
 */
async function ensureDirected(g: Generation, ctx: JobCtx): Promise<Generation> {
  if (g.source !== "drop" || g.prompt) return g
  await patchRow(g.id, { stage: "directing" })
  const d = await directDrop(g, ctx.log)
  if (d.cost) await pushCost(g.id, d.cost)
  const aspectRatio =
    g.kind === "video" && !VIDEO_ASPECT_RATIOS.includes(d.aspectRatio)
      ? "9:16"
      : d.aspectRatio
  const [row] = await db
    .update(generations)
    .set({
      prompt: d.prompt,
      caption: d.caption,
      aspectRatio,
      stage: "queued",
      params: { ...(g.params ?? {}), director: d.meta },
    })
    .where(eq(generations.id, g.id))
    .returning()
  ctx.log(`generation ${g.id}: drop directed (${d.meta.model})`)
  return row
}

// ------------------------------------------------------------------ image job

export async function runImageGeneration(id: string, ctx: JobCtx) {
  let g = await claim(id, true)
  if (!g) return ctx.log(`generation ${id}: not claimable (terminal or leased)`)
  if (g.kind !== "image") return release(id)
  g = await ensureDirected(g, ctx)
  const provider = getProvider(g.provider as ProviderName)
  const model = imageModelFor(g)
  try {
    await patchRow(id, { stage: "composing", model })
    const refs = await Promise.all(
      g.references.map((r) => loadReferenceAsDataUrl(r.mediaUrl))
    )
    const name = await characterName(g.launcher)
    const result = await provider.generateImage({
      model,
      prompt: `${g.prompt}\n\n${characterLine(name, refs.length)}`,
      aspectRatio: g.aspectRatio,
      references: refs,
      quality: imageQualityFor(g),
    })
    await pushCost(id, { step: "image", model, costUsd: result.costUsd })
    await patchRow(id, { stage: "saving" })
    const url = await storage().put(
      `generations/${id}.${extFor(result.contentType)}`,
      result.bytes,
      result.contentType
    )
    await succeed(
      id,
      { outputUrl: url, outputContentType: result.contentType, model },
      ctx.log
    )
  } catch (err) {
    await handleStepError(g, err, ctx.log)
  }
}

async function pushCost(id: string, cost: GenerationProviderCost) {
  await db
    .update(generations)
    .set({
      providerCosts: sql`${generations.providerCosts} || ${JSON.stringify([cost])}::jsonb`,
    })
    .where(eq(generations.id, id))
}

// ------------------------------------------------------------------ video jobs

function videoAspect(ar: string) {
  return ar === "4:5" ? "3:4" : ar
}

export async function runVideoGeneration(id: string, ctx: JobCtx) {
  let g = await claim(id, true)
  if (!g) return ctx.log(`generation ${id}: not claimable (terminal or leased)`)
  if (g.kind !== "video") return release(id)
  g = await ensureDirected(g, ctx)
  // Already submitted (a retried job): never resubmit, just make sure polling continues.
  if (g.providerJobId) {
    await release(id)
    await schedulePoll(id, 1, ctx)
    return
  }
  const provider = getProvider(g.provider as ProviderName)
  const params = g.params ?? {}
  try {
    // Stage 1: a character-consistent still from the references.
    if (!g.stillUrl) {
      const model = imageModelFor(g)
      await patchRow(id, { stage: "composing" })
      const refs = await Promise.all(
        g.references.map((r) => loadReferenceAsDataUrl(r.mediaUrl))
      )
      const name = await characterName(g.launcher)
      const still = await provider.generateImage({
        model,
        prompt: `Opening frame of a short video: ${g.prompt}\n\n${characterLine(name, refs.length)} Cinematic composition, the character clearly visible.`,
        aspectRatio: videoAspect(g.aspectRatio),
        references: refs,
        quality: imageQualityFor(g),
      })
      await pushCost(id, { step: "still", model, costUsd: still.costUsd })
      const stillUrl = await storage().put(
        `generations/${id}-still.${extFor(still.contentType)}`,
        still.bytes,
        still.contentType
      )
      params.stillRemoteUrl = still.remoteUrl
      params.stillModel = model
      await patchRow(id, { stillUrl, params })
    }
  } catch (err) {
    await handleStepError(g, err, ctx.log)
    return
  }

  // Stage 2: submit image-to-video. 4xx -> next model; 5xx/network -> fail (job may exist).
  const firstFrameUrl =
    (params.stillRemoteUrl as string | null) ?? (await stillDataUrl(id))
  const name = await characterName(g.launcher)
  let lastErr: unknown
  // Fallback to the next (pricier) model only when VIDEO_FALLBACK=1; otherwise a rejected
  // submit fails and releases, so the provider cost of a video stays predictable.
  const models = serverEnv().VIDEO_FALLBACK
    ? VIDEO_CONFIG.models
    : VIDEO_CONFIG.models.slice(0, 1)
  for (const [i, model] of models.entries()) {
    if (i > 0) {
      ctx.log(
        `WARN generation ${id}: video FALLBACK ${models[i - 1]} -> ${model} (VIDEO_FALLBACK=1; higher provider cost)`
      )
      params.videoFallback = { from: models[i - 1], to: model }
    }
    try {
      await patchRow(id, { stage: "animating", model })
      const job = await provider.submitVideo({
        model,
        prompt: `${g.prompt}. ${name} moves naturally; keep ${name}'s appearance exactly as in the first frame.`,
        aspectRatio: videoAspect(g.aspectRatio),
        duration: VIDEO_CONFIG.duration,
        resolution: VIDEO_CONFIG.resolution,
        firstFrameUrl,
      })
      await release(id, {
        providerJobId: job.jobId,
        params: { ...params, pollingUrl: job.pollingUrl, videoModel: model },
      })
      ctx.log(`generation ${id}: video job ${job.jobId} submitted (${model})`)
      await schedulePoll(id, 1, ctx)
      return
    } catch (err) {
      lastErr = err
      ctx.log(`generation ${id}: submit ${model} failed: ${errDetail(err)}`)
      // Keep the provider's reason for diagnosis (params is internal, never sent to clients).
      const submitErrors = Array.isArray(params.submitErrors)
        ? params.submitErrors
        : []
      params.submitErrors = [
        ...submitErrors,
        { model, error: errDetail(err).slice(0, 600) },
      ]
      await patchRow(id, { params })
      if (!(err instanceof ProviderError) || err.retry !== "fallback") break
    }
  }
  if (
    lastErr instanceof ProviderError &&
    lastErr.retry === "same" &&
    g.attempts < MAX_ATTEMPTS
  ) {
    // 429 before submission: nothing started upstream, retry later (keeps the stored still).
    await release(id, { error: `retrying: ${errMessage(lastErr)}` })
    throw lastErr
  }
  await failAndRelease(id, errMessage(lastErr), ctx.log)
}

async function stillDataUrl(id: string): Promise<string> {
  const [g] = await db
    .select({ stillUrl: generations.stillUrl })
    .from(generations)
    .where(eq(generations.id, id))
  if (!g?.stillUrl) throw new Error("still missing")
  const key = g.stillUrl.slice(g.stillUrl.indexOf("/media/") + "/media/".length)
  const file = await readLocalMedia(key)
  if (!file) throw new Error("still file missing")
  return `data:${file.contentType};base64,${Buffer.from(file.body).toString("base64")}`
}

async function schedulePoll(id: string, n: number, ctx: JobCtx) {
  await ctx.send(
    GEN_VIDEO_POLL_JOB,
    { generationId: id, n },
    { startAfter: VIDEO_CONFIG.pollSeconds, singletonKey: `${id}:poll:${n}` }
  )
}

export async function pollVideoGeneration(id: string, n: number, ctx: JobCtx) {
  const g = await claim(id, false)
  if (!g) return
  if (g.kind !== "video" || !g.providerJobId) return release(id)
  const params = g.params ?? {}
  const job: VideoJob = {
    jobId: g.providerJobId,
    pollingUrl:
      (params.pollingUrl as string | undefined) ??
      `https://openrouter.ai/api/v1/videos/${g.providerJobId}`,
  }
  const provider = getProvider(g.provider as ProviderName)
  const model =
    (params.videoModel as string | undefined) ??
    g.model ??
    VIDEO_CONFIG.models[0]
  let poll
  try {
    poll = await provider.pollVideo(job)
  } catch (err) {
    ctx.log(`generation ${id}: poll ${n} error: ${errDetail(err)}`)
    poll = { status: "pending" as const }
  }
  if (poll.status === "pending") {
    if (n >= VIDEO_CONFIG.maxPolls) {
      await failAndRelease(id, "The video took too long to render.", ctx.log)
      return
    }
    await release(id)
    await schedulePoll(id, n + 1, ctx)
    return
  }
  if (poll.status === "failed") {
    await failAndRelease(
      id,
      `The video provider failed (${poll.error.slice(0, 160)}).`,
      ctx.log
    )
    return
  }
  try {
    await patchRow(id, { stage: "saving" })
    const video = await provider.downloadVideo(job, poll.contentUrls[0], {
      prompt: g.prompt,
      aspectRatio: videoAspect(g.aspectRatio),
      firstFrame:
        provider.name === "mock" && g.stillUrl
          ? await stillDataUrl(id)
          : undefined,
    })
    const url = await storage().put(
      `generations/${id}.${extFor(video.contentType)}`,
      video.bytes,
      video.contentType
    )
    await pushCost(id, { step: "video", model, costUsd: poll.costUsd })
    await succeed(
      id,
      { outputUrl: url, outputContentType: video.contentType, model },
      ctx.log
    )
  } catch (err) {
    ctx.log(`generation ${id}: download error: ${errDetail(err)}`)
    // Completed upstream; retry the download on the next poll.
    if (n < VIDEO_CONFIG.maxPolls) {
      await release(id)
      await schedulePoll(id, n + 1, ctx)
    } else {
      await failAndRelease(id, "The video could not be downloaded.", ctx.log)
    }
  }
}

// ------------------------------------------------------------------ sweeper

/** Fails generations stuck past the timeout (worker crash, lost job), releasing the reservation. */
export async function sweepStuckGenerations(ctx: JobCtx) {
  const cutoff = new Date(Date.now() - GENERATION_TIMEOUT_MINUTES * 60 * 1000)
  const stuck = await db
    .select({ id: generations.id })
    .from(generations)
    .where(
      and(
        inArray(generations.status, ["queued", "running"]),
        lt(generations.createdAt, cutoff),
        or(
          isNull(generations.lockedUntil),
          lt(generations.lockedUntil, new Date())
        )
      )
    )
    .limit(50)
  for (const s of stuck) await failAndRelease(s.id, "Timed out.", ctx.log)
  if (stuck.length) ctx.log(`swept ${stuck.length} stuck generation(s)`)
}
