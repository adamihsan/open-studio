/** Read queries for the studio server functions (server-only). */
import "@tanstack/react-start/server-only"
import {
  and,
  asc,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  lt,
  ne,
  or,
  type SQL,
} from "drizzle-orm"
import type { Address } from "viem"
import { db, schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import type { Generation } from "@/db/schema/generations"
import { toWire } from "@/lib/amount"
import { serverEnv } from "@/server/env"
import type {
  DropFeed,
  GenerationDto,
  GenerationPage,
  OpenMissionRef,
  StudioCharacter,
} from "./types"

const { characters, characterVariants, generations, users, missions } = schema

export async function listStudioCharacters(
  q?: string,
  limit = 60
): Promise<Array<StudioCharacter>> {
  const where: Array<SQL> = []
  if (q?.trim()) {
    const like = `%${q.trim().replace(/[%_]/g, "")}%`
    where.push(
      or(ilike(characters.name, like), ilike(characters.symbol, like))!
    )
  }
  const rows = await db
    .select()
    .from(characters)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(characters.createdAt))
    .limit(limit)
  return attachVariants(rows)
}

export async function getStudioCharacter(
  launcher: Address
): Promise<StudioCharacter | null> {
  const rows = await db
    .select()
    .from(characters)
    .where(eq(characters.launcher, normAddress(launcher)))
  return (await attachVariants(rows))[0] ?? null
}

async function attachVariants(
  rows: Array<typeof characters.$inferSelect>
): Promise<Array<StudioCharacter>> {
  if (!rows.length) return []
  const variants = await db
    .select()
    .from(characterVariants)
    .where(
      inArray(
        characterVariants.launcher,
        rows.map((r) => r.launcher)
      )
    )
    .orderBy(asc(characterVariants.sortOrder), asc(characterVariants.id))
  return rows.map((c) => {
    const vs = variants.filter((v) => v.launcher === c.launcher)
    return {
      launcher: c.launcher,
      name: c.name,
      symbol: c.symbol,
      status: c.status,
      creator: c.creator,
      coverUrl:
        c.coverUrl ??
        vs.find((v) => v.isCover)?.mediaUrl ??
        vs[0]?.mediaUrl ??
        null,
      variants: vs.map((v) => ({
        id: v.id,
        label: v.label,
        mediaUrl: v.mediaUrl,
        isCover: v.isCover,
      })),
    }
  })
}

const genSelect = {
  g: generations,
  name: characters.name,
  symbol: characters.symbol,
  coverUrl: characters.coverUrl,
  xHandle: users.xHandle,
}

type GenRow = {
  g: Generation
  name: string | null
  symbol: string | null
  coverUrl: string | null
  xHandle: string | null
}

function toDto({ g, name, symbol, coverUrl, xHandle }: GenRow): GenerationDto {
  return {
    id: g.id,
    shareCode: g.shareCode,
    source: g.source,
    caption: g.caption,
    kind: g.kind,
    status: g.status,
    stage: g.stage,
    prompt: g.prompt,
    aspectRatio: g.aspectRatio,
    tier: g.tier,
    outputUrl: g.outputUrl,
    outputContentType: g.outputContentType,
    stillUrl: g.stillUrl,
    cost: toWire(g.cost),
    model: g.provider === "mock" ? "mock provider" : g.model,
    provider: g.provider,
    error:
      g.error?.startsWith("retrying:") && g.status !== "failed"
        ? null
        : g.error,
    createdAt: g.createdAt.toISOString(),
    completedAt: g.completedAt?.toISOString() ?? null,
    launcher: g.launcher,
    character: { name: name ?? "Unknown", symbol: symbol ?? "?", coverUrl },
    author: g.userAddress ? { address: g.userAddress, xHandle } : null,
    references: g.references,
  }
}

function baseQuery() {
  return db
    .select(genSelect)
    .from(generations)
    .leftJoin(characters, eq(characters.launcher, generations.launcher))
    .leftJoin(users, eq(users.address, generations.userAddress))
}

export interface GenerationFilter {
  user?: Address
  source?: "user" | "drop"
  launcher?: Address
  kind?: "image" | "video"
  status?: "active" | "succeeded" | "failed"
  publicOnly?: boolean
  /** With publicOnly: also list mock-provider outputs (local dev only). */
  includeMock?: boolean
  before?: string
  limit?: number
}

export async function listGenerations(
  f: GenerationFilter
): Promise<GenerationPage> {
  const where: Array<SQL> = []
  if (f.user) where.push(eq(generations.userAddress, normAddress(f.user)))
  if (f.source) where.push(eq(generations.source, f.source))
  if (f.launcher) where.push(eq(generations.launcher, normAddress(f.launcher)))
  if (f.kind) where.push(eq(generations.kind, f.kind))
  if (f.publicOnly && !f.includeMock)
    where.push(ne(generations.provider, "mock"))
  if (f.publicOnly || f.status === "succeeded")
    where.push(eq(generations.status, "succeeded"))
  else if (f.status === "failed") where.push(eq(generations.status, "failed"))
  else if (f.status === "active")
    where.push(inArray(generations.status, ["queued", "running"]))
  if (f.before) where.push(lt(generations.createdAt, new Date(f.before)))
  const limit = Math.min(f.limit ?? 24, 60)
  const rows = await baseQuery()
    .where(and(...where))
    .orderBy(desc(generations.createdAt))
    .limit(limit + 1)
  const items = rows.slice(0, limit).map(toDto)
  return {
    items,
    nextCursor: rows.length > limit ? items[items.length - 1].createdAt : null,
  }
}

/**
 * Public listing (gallery, home strip): real outputs only. In local dev, when there is no
 * real output yet, falls back to mock outputs (the UI labels them "mock").
 */
export async function listPublicGenerations(
  f: Omit<GenerationFilter, "publicOnly" | "includeMock" | "user" | "status">
) {
  const real = await listGenerations({ ...f, publicOnly: true })
  if (real.items.length || f.before || serverEnv().isProd) return real
  return listGenerations({ ...f, publicOnly: true, includeMock: true })
}

export async function getGenerationByShareCode(
  code: string
): Promise<GenerationDto | null> {
  const [row] = await baseQuery().where(eq(generations.shareCode, code))
  if (!row) return null
  return toDto(row)
}

export async function getGenerationsByIds(
  user: Address,
  ids: Array<string>
): Promise<Array<GenerationDto>> {
  if (!ids.length) return []
  const rows = await baseQuery().where(
    and(
      eq(generations.userAddress, normAddress(user)),
      inArray(generations.id, ids)
    )
  )
  return rows.map(toDto)
}

/** Open missions per character, for the drops' "Submit to a mission" links. */
export async function openMissionsFor(
  launchers: Array<string>
): Promise<Record<string, Array<OpenMissionRef>>> {
  const out: Record<string, Array<OpenMissionRef>> = {}
  const uniq = [...new Set(launchers.map((l) => l.toLowerCase()))]
  if (!uniq.length) return out
  const rows = await db
    .select({
      launcher: missions.launcher,
      vault: missions.vault,
      missionId: missions.missionId,
      title: missions.title,
      deadline: missions.deadline,
    })
    .from(missions)
    .where(
      and(
        inArray(missions.launcher, uniq as Array<Address>),
        eq(missions.status, "open"),
        gt(missions.deadline, new Date())
      )
    )
    .orderBy(asc(missions.deadline))
  for (const r of rows) {
    ;(out[r.launcher] ??= []).push({
      vault: r.vault,
      missionId: r.missionId.toString(),
      title: r.title,
      deadline: r.deadline.toISOString(),
    })
  }
  return out
}

/** Drops feed (one character or all): succeeded drops, newest first, with open missions. */
export async function listDrops(f: {
  launcher?: Address
  before?: string
  limit?: number
}): Promise<DropFeed> {
  const page = await listPublicGenerations({ ...f, source: "drop" })
  const missionsBy = await openMissionsFor(
    f.launcher ? [f.launcher] : page.items.map((g) => g.launcher)
  )
  return { ...page, missions: missionsBy }
}
