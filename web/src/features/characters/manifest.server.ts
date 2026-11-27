// Owner: agent C. Manifest storage/loading, Flap IPFS metadata upload and manifest -> DB.
// Server-only; shared by server functions and the indexer (no request-scoped imports here).
import "@tanstack/react-start/server-only"
import { eq, sql } from "drizzle-orm"
import { keccak256, type Address, type Hex } from "viem"
import type { DbOrTx } from "@/db/client"
import { schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import { readLocalMedia, storage } from "@/lib/storage"
import { licenceById } from "./rights"
import type { CharacterManifest } from "./types"

export const FLAP_UPLOAD_URL = "https://funcs.flap.sh/api/upload"
export const FLAP_IPFS_GATEWAY = "https://flap.mypinata.cloud/ipfs/"

/** Candle sizes written by the indexer (seconds). */
export const CANDLE_INTERVALS = [60, 900, 3600] as const

// ------------------------------------------------------------------ manifest

export function manifestBytes(manifest: CharacterManifest): Uint8Array {
  return new TextEncoder().encode(JSON.stringify(manifest, null, 2))
}

/** Stores the manifest; manifestHash = keccak256 of exactly the stored bytes. */
export async function storeManifest(
  manifest: CharacterManifest,
  origin: string
): Promise<{ uri: string; hash: Hex }> {
  const bytes = manifestBytes(manifest)
  const hash = keccak256(bytes)
  const url = await storage().put(
    `characters/manifests/${hash.slice(2)}.json`,
    bytes,
    "application/json"
  )
  return { uri: absoluteUrl(url, origin), hash }
}

export function absoluteUrl(url: string, origin: string): string {
  if (/^https?:\/\//.test(url)) return url
  return `${origin.replace(/\/$/, "")}${url.startsWith("/") ? "" : "/"}${url}`
}

/** Reads a URL we may have stored ourselves (local /media/*) or anything else over HTTP. */
export async function readMediaUrl(
  url: string,
  timeoutMs = 8000
): Promise<{ bytes: Uint8Array; contentType: string } | null> {
  let pathname: string | null = null
  try {
    pathname = new URL(url, "http://local").pathname
  } catch {
    return null
  }
  if (pathname.startsWith("/media/")) {
    const local = await readLocalMedia(decodeURIComponent(pathname.slice(7)))
    if (local) return { bytes: local.body, contentType: local.contentType }
  }
  if (!/^https?:\/\//.test(url)) return null
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!res.ok) return null
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      contentType:
        res.headers.get("content-type") ?? "application/octet-stream",
    }
  } catch {
    return null
  }
}

/** Fetch + hash-check a manifest. Returns null when missing, unreadable or mismatched. */
export async function loadManifest(
  uri: string,
  expectedHash: string | null | undefined
): Promise<CharacterManifest | null> {
  const got = await readMediaUrl(uri)
  if (!got) return null
  if (
    expectedHash &&
    keccak256(got.bytes).toLowerCase() !== expectedHash.toLowerCase()
  )
    return null
  try {
    const m = JSON.parse(
      new TextDecoder().decode(got.bytes)
    ) as CharacterManifest
    if (!m || typeof m !== "object" || !Array.isArray(m.variants)) return null
    return m
  } catch {
    return null
  }
}

// ------------------------------------------------------------------ Flap IPFS metadata

/**
 * Uploads token metadata + image to Flap's IPFS endpoint (GraphQL multipart request, see
 * docs.flap.sh "Flap IPFS Gateway"). Returns the metadata CID for the `meta` launch param.
 */
export async function uploadFlapMeta(input: {
  image: Uint8Array
  contentType: string
  description: string
  website: string | null
  creator: Address
}): Promise<string> {
  const operations = {
    query:
      "mutation Create($file: Upload!, $meta: MetadataInput!) { create(file: $file, meta: $meta) }",
    variables: {
      file: null,
      meta: {
        description: input.description,
        website: input.website,
        twitter: null,
        telegram: null,
        creator: input.creator,
      },
    },
  }
  const form = new FormData()
  form.append("operations", JSON.stringify(operations))
  form.append("map", JSON.stringify({ "0": ["variables.file"] }))
  const ext = input.contentType.split("/")[1] ?? "png"
  form.append(
    "0",
    new Blob([input.image as Uint8Array<ArrayBuffer>], {
      type: input.contentType,
    }),
    `image.${ext}`
  )
  const res = await fetch(FLAP_UPLOAD_URL, {
    method: "POST",
    body: form,
    signal: AbortSignal.timeout(20_000),
  })
  const text = await res.text()
  if (!res.ok)
    throw new Error(`Flap upload HTTP ${res.status}: ${text.slice(0, 200)}`)
  let cid: unknown
  try {
    cid = (JSON.parse(text) as { data?: { create?: unknown } }).data?.create
  } catch {
    throw new Error(`Flap upload returned non-JSON: ${text.slice(0, 200)}`)
  }
  if (typeof cid !== "string" || !cid) {
    throw new Error(`Flap upload returned no CID: ${text.slice(0, 200)}`)
  }
  return cid
}

/** Writes manifest description + variants when the row has none yet. */
export async function applyManifest(
  tx: DbOrTx,
  launcher: Address,
  manifest: CharacterManifest
) {
  const key = normAddress(launcher)
  const existing = await tx
    .select({ id: schema.characterVariants.id })
    .from(schema.characterVariants)
    .where(eq(schema.characterVariants.launcher, key))
    .limit(1)
  const variants = manifest.variants
    .filter((v) => typeof v.url === "string" && v.url)
    .slice(0, 6)
  if (!existing.length && variants.length) {
    await tx.insert(schema.characterVariants).values(
      variants.map((v, i) => ({
        launcher: key,
        label: String(v.label || `Variant ${i + 1}`).slice(0, 60),
        mediaUrl: v.url,
        sortOrder: i,
        isCover: i === 0,
      }))
    )
  }
  await tx
    .update(schema.characters)
    .set({
      description: sql`case when ${schema.characters.description} = '' then ${String(manifest.description ?? "").slice(0, 2000)} else ${schema.characters.description} end`,
      coverUrl: sql`coalesce(${schema.characters.coverUrl}, ${variants[0]?.url ?? null})`,
      rightsLicence:
        manifest.rights?.attested === true && licenceById(manifest.rights.licence)
          ? manifest.rights.licence
          : null,
      updatedAt: new Date(),
    })
    .where(eq(schema.characters.launcher, key))
}
