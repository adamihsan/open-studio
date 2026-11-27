// Owner: agent E. Mission metadata JSON (stored through storage(); its URL is the on-chain metadataURI).
import "@tanstack/react-start/server-only"
import { randomUUID } from "node:crypto"
import { z } from "zod"
import { readLocalMedia, storage } from "@/lib/storage"

export const missionMetadataSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().max(2000).default(""),
  kpi: z.enum(["views", "likes", "reposts"]),
  hashtags: z
    .array(z.string().trim().regex(/^#?[A-Za-z0-9_]{1,40}$/))
    .max(5)
    .default([])
    .transform((tags) => tags.map((t) => (t.startsWith("#") ? t : `#${t}`))),
})

export type MissionMetadata = z.infer<typeof missionMetadataSchema>

export async function storeMissionMetadata(meta: MissionMetadata & { vault: string }) {
  const body = JSON.stringify({ version: 1, ...meta })
  return storage().put(
    `missions/${randomUUID()}.json`,
    new TextEncoder().encode(body),
    "application/json"
  )
}

/** Best effort: returns null for unreadable / foreign metadata (never throws). */
export async function readMissionMetadata(uri: string): Promise<MissionMetadata | null> {
  try {
    let text: string | null = null
    const local = /(?:^|\/)media\/(missions\/[A-Za-z0-9._-]+\.json)$/.exec(uri)
    if (local) {
      const file = await readLocalMedia(local[1])
      if (file) text = new TextDecoder().decode(file.body)
    }
    if (text === null && /^https?:\/\//.test(uri)) {
      const res = await fetch(uri, { signal: AbortSignal.timeout(5_000) })
      if (res.ok) text = await res.text()
    }
    if (text === null) return null
    const parsed = missionMetadataSchema.safeParse(JSON.parse(text))
    return parsed.success ? parsed.data : null
  } catch {
    return null
  }
}
