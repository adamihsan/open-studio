// Studio composer: character, references, prompt, kind, aspect ratio, model tier, cost, submit.
// Funding: the character's on-chain studio budget; the viewer needs to be its creator, a backer
// or a holder, within a daily allowance (see StudioAccess).
import { useHydrated } from "@/hooks/use-hydrated"
import { useEffect, useMemo, useState } from "react"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckIcon, FilmIcon, ImageIcon, SparklesIcon } from "lucide-react"
import { toast } from "sonner"
import { Button } from "@/components/ui/button"
import { Kbd } from "@/components/ui/kbd"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { Switch } from "@/components/ui/switch"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { WalletButton } from "@/components/wallet/wallet-button"
import { useSession } from "@/lib/session"
import { cn } from "@/lib/utils"
import {
  ASPECT_RATIOS,
  generationPrice,
  IMAGE_TIER_KEYS,
  IMAGE_TIERS,
  MAX_PROMPT_LENGTH,
  MAX_REFERENCES,
  VIDEO_ASPECT_RATIOS,
  VIDEO_CONFIG,
  type AspectRatio,
  type ImageTier,
} from "../config"
import { createGenerationFn, studioStatusQuery } from "../functions"
import type { GenerationDto, StudioCharacter } from "../types"
import { CharacterPicker } from "./character-picker"
import { errorMessage, usdLabel } from "./format"
import { StudioAccess } from "./studio-access"

const DEV = import.meta.env.DEV

const PROMPT_IDEAS = [
  "riding a bicycle through Bangkok at night, neon reflections",
  "as a tiny astronaut on the moon, soft studio lighting",
  "reading a book in a cozy café, watercolor style",
  "surfing a giant wave at sunset, cinematic",
]

function Label({
  children,
  hint,
}: {
  children: React.ReactNode
  hint?: React.ReactNode
}) {
  return (
    <div className="flex items-baseline justify-between gap-2">
      <span className="text-xs font-medium text-muted-foreground">
        {children}
      </span>
      {hint ? (
        <span className="text-xs text-muted-foreground">{hint}</span>
      ) : null}
    </div>
  )
}

export function StudioComposer({
  character,
  characterLoading,
  onCharacterChange,
  onCreated,
}: {
  character: StudioCharacter | null
  characterLoading?: boolean
  onCharacterChange: (c: StudioCharacter) => void
  onCreated: (g: GenerationDto) => void
}) {
  const qc = useQueryClient()
  const { user, isLoading: sessionLoading } = useSession()
  const [variantIds, setVariantIds] = useState<Array<number>>([])
  const [prompt, setPrompt] = useState("")
  const [kind, setKind] = useState<"image" | "video">("image")
  const [aspect, setAspect] = useState<AspectRatio>("1:1")
  const [tier, setTier] = useState<ImageTier>("fast")
  // Dev builds default to the free mock provider so local testing never spends.
  const [mock, setMock] = useState<boolean>(DEV)

  // Default references when the character changes: cover (or first) variant.
  const launcher = character?.launcher
  useEffect(() => {
    if (!character) return setVariantIds([])
    const first =
      character.variants.find((v) => v.isCover) ?? character.variants[0]
    setVariantIds(first ? [first.id] : [])
  }, [launcher])

  useEffect(() => {
    if (kind === "video" && !VIDEO_ASPECT_RATIOS.includes(aspect))
      setAspect("3:4")
  }, [kind, aspect])

  const cost = generationPrice(kind, tier)
  // Session-dependent: show it only after hydration so the first render matches the server HTML.
  const hydrated = useHydrated()
  const statusQ = useQuery({
    ...studioStatusQuery(launcher),
    enabled: !!launcher,
  })
  const status = hydrated ? statusQ.data : undefined
  const blocked = !!status?.block && status.block !== "signed_out"
  const short = !!status?.me?.role && BigInt(status.me.remaining) < cost
  const trimmed = prompt.trim()

  const problem = useMemo(() => {
    if (!character) return "Choose a character"
    if (!variantIds.length) return "Pick at least one reference"
    if (trimmed.length < 3) return "Describe the scene"
    return null
  }, [character, variantIds.length, trimmed.length])

  const create = useMutation({
    mutationFn: () =>
      createGenerationFn({
        data: {
          launcher: character!.launcher,
          variantIds,
          prompt: trimmed,
          kind,
          aspectRatio: aspect,
          tier,
          mock: DEV ? mock : undefined,
        },
      }),
    onSuccess: (g) => {
      onCreated(g)
      void qc.invalidateQueries({ queryKey: ["studio", "mine"] })
      void qc.invalidateQueries({ queryKey: ["studio", "status"] })
      toast.success(kind === "video" ? "Video queued" : "Image queued", {
        description: `${usdLabel(g.cost)} reserved from ${character?.name ?? "the character"}'s studio budget.`,
      })
    },
    onError: (err) => {
      toast.error(errorMessage(err, "Could not start the generation"))
      void qc.invalidateQueries({ queryKey: ["studio", "status"] })
    },
  })

  const canSubmit =
    !!user && !problem && !short && !blocked && !create.isPending
  const submit = () => {
    if (canSubmit) create.mutate()
  }

  function toggleVariant(id: number) {
    setVariantIds((cur) =>
      cur.includes(id)
        ? cur.filter((x) => x !== id)
        : cur.length >= MAX_REFERENCES
          ? [...cur.slice(1), id]
          : [...cur, id]
    )
  }

  return (
    <form
      className="flex flex-col gap-5 rounded-xl border bg-card p-4"
      onSubmit={(e) => {
        e.preventDefault()
        submit()
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
          e.preventDefault()
          submit()
        }
      }}
    >
      <div className="flex flex-col gap-2">
        <Label>Character</Label>
        <CharacterPicker
          value={character}
          loading={characterLoading}
          onChange={onCharacterChange}
        />
      </div>

      <div className="flex flex-col gap-2">
        <Label hint={`${variantIds.length}/${MAX_REFERENCES}`}>
          References
        </Label>
        {characterLoading ? (
          <div className="grid grid-cols-4 gap-1.5">
            {Array.from({ length: 4 }).map((_, i) => (
              <Skeleton key={i} className="aspect-square rounded-md" />
            ))}
          </div>
        ) : !character ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            Pick a character to see its reference images.
          </p>
        ) : !character.variants.length ? (
          <p className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
            This character has no reference images yet.
          </p>
        ) : (
          <div className="grid grid-cols-4 gap-1.5">
            {character.variants.map((v) => {
              const on = variantIds.includes(v.id)
              const order = variantIds.indexOf(v.id) + 1
              return (
                <button
                  key={v.id}
                  type="button"
                  onClick={() => toggleVariant(v.id)}
                  aria-pressed={on}
                  title={v.label}
                  className={cn(
                    "ring-hairline relative aspect-square overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-3 focus-visible:ring-ring",
                    on && "ring-2 ring-primary"
                  )}
                >
                  <img
                    src={v.mediaUrl}
                    alt={v.label}
                    className={cn(
                      "size-full object-cover transition-opacity",
                      !on && "opacity-60 hover:opacity-90"
                    )}
                  />
                  {on ? (
                    <span className="absolute top-1 right-1 flex size-4 items-center justify-center rounded-full bg-primary font-mono text-[0.6rem] text-primary-foreground">
                      {variantIds.length > 1 ? (
                        order
                      ) : (
                        <CheckIcon className="size-3" />
                      )}
                    </span>
                  ) : null}
                </button>
              )
            })}
          </div>
        )}
      </div>

      <div className="flex flex-col gap-2">
        <Label
          hint={
            <span className="font-mono tabular-nums">
              {prompt.length}/{MAX_PROMPT_LENGTH}
            </span>
          }
        >
          Prompt
        </Label>
        <Textarea
          value={prompt}
          maxLength={MAX_PROMPT_LENGTH}
          onChange={(e) => setPrompt(e.target.value)}
          rows={4}
          placeholder={
            character
              ? `${character.name} ${PROMPT_IDEAS[0]}`
              : "Describe the scene"
          }
          className="min-h-24 resize-y text-sm"
          aria-label="Prompt"
        />
        {!prompt && character ? (
          <div className="flex flex-wrap gap-1">
            {PROMPT_IDEAS.slice(0, 3).map((idea) => (
              <button
                key={idea}
                type="button"
                onClick={() => setPrompt(`${character.name} ${idea}`)}
                className="max-w-full truncate rounded-full border px-2 py-0.5 text-xs text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
              >
                {idea}
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <div className="flex flex-col gap-2">
        <Label>Output</Label>
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={0}
          value={kind}
          onValueChange={(v) => v && setKind(v as "image" | "video")}
          aria-label="Output type"
          className="w-full"
        >
          <ToggleGroupItem
            value="image"
            aria-label="Image"
            className="flex-1 justify-between gap-2"
          >
            <span className="flex items-center gap-1.5">
              <ImageIcon />
              Image
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              {usdLabel(generationPrice("image", tier))}
            </span>
          </ToggleGroupItem>
          <ToggleGroupItem
            value="video"
            aria-label="Video"
            className="flex-1 justify-between gap-2"
          >
            <span className="flex items-center gap-1.5">
              <FilmIcon />
              Video · {VIDEO_CONFIG.duration}s
            </span>
            <span className="font-mono text-xs text-muted-foreground">
              {usdLabel(generationPrice("video", tier))}
            </span>
          </ToggleGroupItem>
        </ToggleGroup>
      </div>

      <div className="flex flex-col gap-2">
        <Label>Aspect ratio</Label>
        <ToggleGroup
          type="single"
          size="sm"
          variant="outline"
          spacing={0}
          value={aspect}
          onValueChange={(v) => v && setAspect(v as AspectRatio)}
          aria-label="Aspect ratio"
          className="w-full"
        >
          {ASPECT_RATIOS.map((r) => (
            <ToggleGroupItem
              key={r}
              value={r}
              disabled={kind === "video" && !VIDEO_ASPECT_RATIOS.includes(r)}
              className="flex-1 font-mono text-xs"
            >
              {r}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
      </div>

      <div className="flex flex-col gap-2">
        <Label hint={kind === "video" ? "for the first frame" : undefined}>
          Model
        </Label>
        <ToggleGroup
          type="single"
          variant="outline"
          spacing={0}
          value={tier}
          onValueChange={(v) => v && setTier(v as ImageTier)}
          aria-label="Model"
          className="w-full"
        >
          {IMAGE_TIER_KEYS.map((t) => (
            <ToggleGroupItem
              key={t}
              value={t}
              className="flex-1"
              title={IMAGE_TIERS[t].description}
            >
              {IMAGE_TIERS[t].label}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <p className="text-xs text-muted-foreground">
          {IMAGE_TIERS[tier].description}
          {kind === "video" ? " Animated with HeyGen Video at 480p." : ""}
        </p>
      </div>

      {DEV ? (
        <label className="flex items-center justify-between gap-3 rounded-lg border border-dashed px-3 py-2 text-xs">
          <span className="flex flex-col">
            <span className="font-medium">Mock provider</span>
            <span className="text-muted-foreground">
              Dev only. Free placeholder output; turn off to call OpenRouter.
            </span>
          </span>
          <Switch
            checked={mock}
            onCheckedChange={setMock}
            aria-label="Use mock provider"
          />
        </label>
      ) : null}

      <div className="flex flex-col gap-3 border-t pt-4">
        <StudioAccess
          status={status}
          loading={!!launcher && (!hydrated || statusQ.isPending)}
          cost={cost}
        />

        {!user && !sessionLoading ? (
          <div className="flex flex-col items-stretch gap-2">
            <p className="text-xs text-muted-foreground">
              Sign in to generate. Backers and holders of a launched character
              can prompt its studio every day.
            </p>
            <WalletButton />
          </div>
        ) : (
          <Button type="submit" size="xl" disabled={!canSubmit}>
            {create.isPending ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <SparklesIcon data-icon="inline-start" />
            )}
            {create.isPending
              ? "Starting…"
              : problem && character
                ? problem
                : blocked
                  ? "Not available"
                  : short
                    ? "Allowance used up"
                    : `Generate ${kind}`}
            {!create.isPending && !problem && !blocked && !short ? (
              <Kbd className="ml-auto hidden bg-primary-foreground/15 text-primary-foreground sm:inline-flex">
                ⌘↵
              </Kbd>
            ) : null}
          </Button>
        )}
        <p className="text-center text-[0.7rem] text-muted-foreground">
          Paid at cost from {character?.name ?? "the character"}&apos;s studio
          budget. The more it raises and trades, the more gets made.
        </p>
      </div>
    </form>
  )
}
