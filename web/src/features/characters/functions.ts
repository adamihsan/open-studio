// Server functions + query options for characters (launch wizard, explore, character page).
// Owner: agent C. Heavy helpers live in ./characters.server.ts and ./manifest.server.ts.
import { queryOptions } from "@tanstack/react-query"
import { createServerFn } from "@tanstack/react-start"
import { keccak256 } from "viem"
import { z } from "zod"
import { authMiddleware } from "@/server/middleware"
import { httpError } from "@/server/auth"
import { storage } from "@/lib/storage"
import type {
  CharacterActivity,
  CharacterDetail,
  CharacterListItem,
  CharacterManifest,
  DirectoryStats,
  PreparedLaunch,
} from "./types"
import {
  getCharacter,
  getCharacterActivity,
  listCharacters,
  requestOrigin,
  syncCharacterFromChain,
} from "./characters.server"
import {
  absoluteUrl,
  readMediaUrl,
  storeManifest,
  uploadFlapMeta,
} from "./manifest.server"
import { LICENCE_IDS, RIGHTS_STATEMENT, licenceById } from "./rights"

const zAddress = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, "invalid address")
  .transform((a) => a.toLowerCase())

export const IMAGE_TYPES = [
  "image/png",
  "image/jpeg",
  "image/webp",
  "image/gif",
] as const
export const MAX_IMAGE_BYTES = 8 * 1024 * 1024
export const MAX_VARIANTS = 6

// ------------------------------------------------------------------ explore

export const directoryFilter = z.enum(["all", "funding", "live"])
export type DirectoryFilter = z.infer<typeof directoryFilter>

export const listCharactersFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      q: z.string().max(80).optional(),
      filter: directoryFilter.optional(),
    })
  )
  .handler(
    async ({
      data,
    }): Promise<{ items: Array<CharacterListItem>; stats: DirectoryStats }> =>
      listCharacters(data)
  )

export const charactersListQuery = (q?: string, filter?: DirectoryFilter) =>
  queryOptions({
    queryKey: ["characters", "list", q ?? "", filter ?? "all"],
    queryFn: () => listCharactersFn({ data: { q, filter } }),
    staleTime: 5_000,
    refetchInterval: 15_000,
  })

// ------------------------------------------------------------------ character page

export const getCharacterFn = createServerFn({ method: "GET" })
  .validator(z.object({ launcher: zAddress }))
  .handler(async ({ data }): Promise<CharacterDetail | null> => {
    const found = await getCharacter(data.launcher)
    if (found) return found
    // Not indexed yet: read it straight from the chain (it may have just been created).
    const ok = await syncCharacterFromChain(data.launcher).catch(() => false)
    return ok ? getCharacter(data.launcher) : null
  })

export const characterQuery = (launcher: string) =>
  queryOptions({
    queryKey: ["characters", "detail", launcher.toLowerCase()],
    queryFn: () => getCharacterFn({ data: { launcher } }),
    staleTime: 5_000,
    refetchInterval: 20_000,
  })

export const getCharacterActivityFn = createServerFn({ method: "GET" })
  .validator(
    z.object({
      launcher: zAddress,
      interval: z.union([z.literal(60), z.literal(900), z.literal(3600)]),
    })
  )
  .handler(async ({ data }): Promise<CharacterActivity> =>
    getCharacterActivity(data.launcher, data.interval)
  )

export const characterActivityQuery = (
  launcher: string,
  interval: 60 | 900 | 3600 = 60
) =>
  queryOptions({
    queryKey: ["characters", "activity", launcher.toLowerCase(), interval],
    queryFn: () => getCharacterActivityFn({ data: { launcher, interval } }),
    staleTime: 3_000,
    refetchInterval: 5_000,
  })

/**
 * Re-reads a launcher from the chain into the DB (status, raised, addresses). Called after
 * the user's own txs so the directory is right without waiting for the indexer. Read-only
 * on chain; only accepts launchers of our factory.
 */
export const syncCharacterFn = createServerFn({ method: "POST" })
  .validator(z.object({ launcher: zAddress }))
  .handler(async ({ data }): Promise<{ ok: boolean }> => {
    const ok = await syncCharacterFromChain(data.launcher)
    return { ok }
  })

// ------------------------------------------------------------------ launch wizard

/** Upload one variant image (multipart: field "file"). Content-addressed by keccak256. */
export const uploadVariantImageFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator((input: unknown) => {
    if (!(input instanceof FormData)) throw new Error("Expected form data")
    const file = input.get("file")
    if (!(file instanceof File)) throw new Error("Missing file")
    return file
  })
  .handler(async ({ data: file }) => {
    const type = file.type as (typeof IMAGE_TYPES)[number]
    if (!IMAGE_TYPES.includes(type)) {
      throw httpError(400, "Use a PNG, JPEG, WebP or GIF image")
    }
    if (file.size > MAX_IMAGE_BYTES)
      throw httpError(400, "Images must be 8 MB or smaller")
    const bytes = new Uint8Array(await file.arrayBuffer())
    const hash = keccak256(bytes)
    const url = await storage().put(
      `characters/variants/${hash.slice(2)}`,
      bytes,
      type
    )
    return {
      url: absoluteUrl(url, requestOrigin()),
      hash,
      contentType: type,
      size: bytes.length,
    }
  })

const zVariant = z.object({
  label: z.string().trim().min(1, "Label each variant").max(40),
  url: z.string().url(),
  hash: z.string().regex(/^0x[0-9a-f]{64}$/),
  contentType: z.enum(IMAGE_TYPES),
})

export const launchInput = z.object({
  name: z.string().trim().min(1).max(64),
  symbol: z
    .string()
    .trim()
    .regex(/^[A-Z0-9]{2,10}$/, "2 to 10 letters or digits"),
  description: z.string().trim().min(1).max(1000),
  variants: z.array(zVariant).min(1).max(MAX_VARIANTS),
  rightsAttested: z.literal(true, { message: "Confirm you hold the rights to this character" }),
  licence: z.enum(LICENCE_IDS),
})

/**
 * Builds + stores the character manifest (manifestHash = keccak256 of the stored bytes) and
 * uploads token metadata + the cover image to Flap's IPFS endpoint for the `meta` param.
 * The Flap upload is best-effort: on failure `meta` is "" (allowed by the factory) and the
 * error is returned so the UI can say so.
 */
export const prepareLaunchFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(launchInput)
  .handler(async ({ data, context }): Promise<PreparedLaunch> => {
    const origin = requestOrigin()
    const manifest: CharacterManifest = {
      schema: "osp.character/v2",
      name: data.name,
      symbol: data.symbol,
      description: data.description,
      creator: context.user.address.toLowerCase(),
      variants: data.variants.map((v) => ({
        label: v.label,
        url: v.url,
        hash: v.hash,
        contentType: v.contentType,
      })),
      rights: {
        attested: true,
        statement: RIGHTS_STATEMENT,
        attestedBy: context.user.address.toLowerCase(),
        licence: data.licence,
        licenceText: licenceById(data.licence)!.text,
      },
      createdAt: new Date().toISOString(),
    }
    const { uri, hash } = await storeManifest(manifest, origin)

    let meta = ""
    let metaError: string | null = null
    try {
      const cover = await readMediaUrl(data.variants[0].url)
      if (!cover) throw new Error("Could not read the cover image")
      meta = await uploadFlapMeta({
        image: cover.bytes,
        contentType: data.variants[0].contentType,
        description: data.description.slice(0, 500),
        website: origin.startsWith("http://localhost") ? null : origin,
        creator: context.user.address,
      })
    } catch (err) {
      metaError = err instanceof Error ? err.message : String(err)
      console.warn("[characters] Flap metadata upload failed:", metaError)
    }
    return { manifestUri: uri, manifestHash: hash, meta, metaError }
  })

/** After the newLauncher receipt: persist the character from chain + manifest right away. */
export const recordLaunchFn = createServerFn({ method: "POST" })
  .middleware([authMiddleware])
  .validator(z.object({ launcher: zAddress }))
  .handler(async ({ data }): Promise<{ ok: boolean }> => {
    const ok = await syncCharacterFromChain(data.launcher)
    if (!ok) throw httpError(404, "Not a launcher of this factory")
    return { ok }
  })
