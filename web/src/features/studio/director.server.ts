/**
 * Drop director (server-only): an LLM on OpenRouter chat completions writes the scene prompt
 * and a suggested X caption for an automatic drop, from the character (name, description,
 * variants), the creator's standing direction and the themes of open missions.
 *
 *   POST /api/v1/chat/completions { model, messages, response_format: { type: "json_schema" },
 *                                   max_tokens, temperature, usage: { include: true } }
 *     -> { choices: [{ message: { content } }], usage: { cost, prompt_tokens, completion_tokens } }
 *
 * The mock director (GENERATION_PROVIDER=mock, no key, or a mock-provider drop) composes a
 * template scene offline. Any director error also falls back to the template: a drop never
 * fails because of its caption.
 */
import "@tanstack/react-start/server-only"
import { and, desc, eq, gt, ne } from "drizzle-orm"
import { db, schema } from "@/db/client"
import type {
  Generation,
  GenerationProviderCost,
} from "@/db/schema/generations"
import { serverEnv } from "@/server/env"
import {
  ASPECT_RATIOS,
  DIRECTOR_CONFIG,
  DROP_ASPECTS,
  MAX_CAPTION_LENGTH,
  MAX_PROMPT_LENGTH,
  VIDEO_CONFIG,
  type AspectRatio,
} from "./config"

export interface DirectorContext {
  name: string
  symbol: string
  description: string
  variants: Array<string>
  direction: string
  missions: Array<{
    title: string
    description: string
    hashtags: Array<string>
  }>
  recent: Array<string>
  kind: "image" | "video"
}

export interface DirectedDrop {
  prompt: string
  caption: string
  aspectRatio: AspectRatio
  cost: GenerationProviderCost | null
  meta: {
    model: string
    fallback?: string
    tokens?: { in: number; out: number }
  }
}

export async function loadDirectorContext(
  g: Generation
): Promise<DirectorContext> {
  const [c] = await db
    .select()
    .from(schema.characters)
    .where(eq(schema.characters.launcher, g.launcher))
  const [settings] = await db
    .select()
    .from(schema.studioSettings)
    .where(eq(schema.studioSettings.launcher, g.launcher))
  const missions = await db
    .select({
      title: schema.missions.title,
      description: schema.missions.description,
      hashtags: schema.missions.hashtags,
    })
    .from(schema.missions)
    .where(
      and(
        eq(schema.missions.launcher, g.launcher),
        eq(schema.missions.status, "open"),
        gt(schema.missions.deadline, new Date())
      )
    )
    .limit(5)
    .catch(() => [])
  const recent = await db
    .select({ prompt: schema.generations.prompt })
    .from(schema.generations)
    .where(
      and(
        eq(schema.generations.launcher, g.launcher),
        eq(schema.generations.source, "drop"),
        ne(schema.generations.id, g.id),
        ne(schema.generations.prompt, "")
      )
    )
    .orderBy(desc(schema.generations.createdAt))
    .limit(4)
  return {
    name: c?.name ?? "the character",
    symbol: c?.symbol ?? "",
    description: c?.description ?? "",
    variants: g.references.map((r) => r.label).filter(Boolean),
    direction: settings?.direction ?? "",
    missions,
    recent: recent.map((r) => r.prompt),
    kind: g.kind,
  }
}

// ------------------------------------------------------------------ prompt

function systemPrompt() {
  return [
    "You are the art director of an AI studio that makes social posts featuring one original character.",
    "Write ONE fresh scene for an image generator (the character's reference images are attached separately, so describe the scene, action, setting, mood, lighting and style, not the character's design).",
    "Then write a short, natural X (Twitter) caption a fan could post with it.",
    "Rules: follow the creator's direction; when there are open missions, make the scene and caption fit one mission's theme and include its hashtags; never repeat a recent scene;",
    `the caption is at most ${MAX_CAPTION_LENGTH} characters, includes the $TICKER once, no more than 2 emoji, no links, no quotes around it;`,
    "keep everything brand-safe (no real people, no violence, nothing sexual).",
    "Answer with JSON only.",
  ].join(" ")
}

function userPrompt(ctx: DirectorContext) {
  const lines = [
    `Character: ${ctx.name} ($${ctx.symbol})`,
    ctx.description ? `About: ${ctx.description.slice(0, 500)}` : null,
    ctx.variants.length ? `Reference looks: ${ctx.variants.join(", ")}` : null,
    `Creator's standing direction: ${ctx.direction.trim() || "(none, use your judgement)"}`,
    ctx.missions.length
      ? `Open missions:\n${ctx.missions
          .map(
            (m) =>
              `- ${m.title || "Untitled"}${m.description ? `: ${m.description.slice(0, 200)}` : ""}${m.hashtags.length ? ` [${m.hashtags.join(" ")}]` : ""}`
          )
          .join("\n")}`
      : "Open missions: none",
    ctx.recent.length
      ? `Recent scenes (do not repeat):\n${ctx.recent.map((r) => `- ${r.slice(0, 120)}`).join("\n")}`
      : null,
    ctx.kind === "video"
      ? `Output: a ${VIDEO_CONFIG.duration}-second video; describe a single continuous motion that starts from a strong opening frame.`
      : "Output: a single still image.",
    `Pick aspect_ratio from: ${DROP_ASPECTS.join(", ")} (vertical suits X mobile).`,
  ]
  return lines.filter(Boolean).join("\n")
}

const SCHEMA = {
  name: "drop",
  strict: true,
  schema: {
    type: "object",
    additionalProperties: false,
    required: ["scene", "caption", "aspect_ratio"],
    properties: {
      scene: {
        type: "string",
        description: "Prompt for the image model, 1-3 sentences.",
      },
      caption: { type: "string", description: "Suggested X caption." },
      aspect_ratio: { type: "string", enum: [...DROP_ASPECTS] },
    },
  },
}

function clean(s: unknown, max: number) {
  return typeof s === "string"
    ? s
        .replace(/\s+/g, " ")
        .replace(/^["']|["']$/g, "")
        .trim()
        .slice(0, max)
    : ""
}

function ensureTicker(caption: string, ctx: DirectorContext) {
  if (!ctx.symbol || caption.includes(`$${ctx.symbol}`)) return caption
  return `${caption} $${ctx.symbol}`.slice(0, MAX_CAPTION_LENGTH)
}

function parseAspect(v: unknown): AspectRatio {
  return typeof v === "string" &&
    (ASPECT_RATIOS as ReadonlyArray<string>).includes(v)
    ? (v as AspectRatio)
    : "4:5"
}

// ------------------------------------------------------------------ mock

const MOCK_SCENES = [
  "exploring a rooftop garden at golden hour, warm light, shallow depth of field",
  "sipping bubble tea at a night market stall, neon signs and soft bokeh",
  "skateboarding down a sunny boardwalk, motion blur, playful energy",
  "reading under a giant mushroom in a misty forest, storybook watercolor",
  "waving from a hot air balloon over pastel hills, wide cinematic shot",
  "building a sandcastle at the beach, bright midday sun, joyful",
]

export function mockDirect(
  ctx: DirectorContext,
  seed: string
): Omit<DirectedDrop, "cost" | "meta"> {
  let h = 0
  for (const ch of seed) h = (h * 31 + ch.charCodeAt(0)) >>> 0
  const scene = MOCK_SCENES[h % MOCK_SCENES.length]
  const mission = ctx.missions[0]
  const tags = mission?.hashtags.slice(0, 2).join(" ") ?? ""
  const theme = mission?.title ? ` for "${mission.title}"` : ""
  const direction = ctx.direction.trim()
    ? ` ${ctx.direction.trim().slice(0, 120)}.`
    : ""
  return {
    prompt: `${ctx.name} ${scene}.${direction}`.slice(0, MAX_PROMPT_LENGTH),
    caption: ensureTicker(
      `${ctx.name} is out ${scene.split(",")[0]}${theme} ✨ ${tags}`
        .replace(/\s+/g, " ")
        .trim(),
      ctx
    ).slice(0, MAX_CAPTION_LENGTH),
    aspectRatio:
      ctx.kind === "video" ? "9:16" : DROP_ASPECTS[h % DROP_ASPECTS.length],
  }
}

// ------------------------------------------------------------------ OpenRouter

async function callModel(model: string, ctx: DirectorContext, key: string) {
  const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${key}`,
      "Content-Type": "application/json",
      "X-Title": "Open Studio Protocol",
    },
    body: JSON.stringify({
      model,
      messages: [
        { role: "system", content: systemPrompt() },
        { role: "user", content: userPrompt(ctx) },
      ],
      response_format: { type: "json_schema", json_schema: SCHEMA },
      max_tokens: DIRECTOR_CONFIG.maxTokens,
      temperature: DIRECTOR_CONFIG.temperature,
      usage: { include: true },
    }),
    signal: AbortSignal.timeout(45_000),
  })
  const text = await res.text()
  if (!res.ok)
    throw new Error(`director ${model} ${res.status}: ${text.slice(0, 300)}`)
  const json = JSON.parse(text) as {
    model?: string
    choices?: Array<{ message?: { content?: string } }>
    usage?: {
      cost?: number
      prompt_tokens?: number
      completion_tokens?: number
      /** BYOK keys report cost 0 and the provider's charge here. */
      cost_details?: { upstream_inference_cost?: number }
    }
  }
  const content = json.choices?.[0]?.message?.content ?? ""
  const body = content.slice(content.indexOf("{"), content.lastIndexOf("}") + 1)
  const out = JSON.parse(body) as Record<string, unknown>
  const scene = clean(out.scene, MAX_PROMPT_LENGTH - 40)
  const caption = clean(out.caption, MAX_CAPTION_LENGTH)
  if (scene.length < 10 || caption.length < 5)
    throw new Error(`director ${model}: empty output`)
  return {
    scene,
    caption,
    aspect: parseAspect(out.aspect_ratio),
    costUsd:
      json.usage?.cost ||
      json.usage?.cost_details?.upstream_inference_cost ||
      null,
    tokens: {
      in: json.usage?.prompt_tokens ?? 0,
      out: json.usage?.completion_tokens ?? 0,
    },
  }
}

/** Writes the drop's scene + caption. Never throws. */
export async function directDrop(
  g: Generation,
  log: (...a: Array<unknown>) => void = () => {}
): Promise<DirectedDrop> {
  const ctx = await loadDirectorContext(g)
  const key = serverEnv().OPENROUTER_API_KEY
  const useMock =
    g.provider === "mock" || serverEnv().GENERATION_PROVIDER === "mock" || !key
  const fallback = (reason: string): DirectedDrop => ({
    ...mockDirect(ctx, g.id),
    cost: null,
    meta: { model: "mock director", fallback: reason },
  })
  if (useMock) return { ...fallback("mock"), meta: { model: "mock director" } }
  let lastErr = ""
  let spent = 0
  const override = serverEnv().DROP_DIRECTOR_MODEL
  const models = override ? [override] : DIRECTOR_CONFIG.models
  for (const model of models) {
    try {
      const r = await callModel(model, ctx, key)
      // usage.cost can come back 0/absent: fall back to tokens x list price.
      const estimate =
        (r.tokens.in * DIRECTOR_CONFIG.priceInPerM +
          r.tokens.out * DIRECTOR_CONFIG.priceOutPerM) /
        1_000_000
      spent += r.costUsd && r.costUsd > 0 ? r.costUsd : estimate
      return {
        prompt: (r.scene.toLowerCase().includes(ctx.name.toLowerCase())
          ? r.scene
          : `${ctx.name}: ${r.scene}`
        ).slice(0, MAX_PROMPT_LENGTH),
        caption: ensureTicker(r.caption, ctx),
        aspectRatio: r.aspect,
        cost: { step: "director", model, costUsd: spent },
        meta: { model, tokens: r.tokens },
      }
    } catch (err) {
      lastErr = err instanceof Error ? err.message : String(err)
      log(`drop ${g.id}: ${lastErr}`)
    }
  }
  return fallback(lastErr.slice(0, 200))
}
