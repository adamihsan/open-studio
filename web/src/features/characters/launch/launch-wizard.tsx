// Owner: agent C. Launch wizard: details, variants, funding, review + the launch pipeline
// (manifest -> Flap metadata -> salt -> Portal.newLauncher -> persist -> redirect).
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { useEffect, useMemo, useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { useQueryClient } from "@tanstack/react-query"
import { useBalance, useReadContract } from "wagmi"
import { encodeAbiParameters, formatEther, parseEventLogs } from "viem"
import {
  AlertCircleIcon,
  ArrowRightIcon,
  CheckIcon,
  ImagePlusIcon,
  InfoIcon,
  RotateCcwIcon,
  StarIcon,
  XIcon,
} from "lucide-react"
import { toast } from "sonner"
import {
  characterConfigAbiParameters,
  characterLauncherFactoryAbi,
  flapAddresses,
  flapPortalAbi,
} from "@/contracts"
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  Field,
  FieldDescription,
  FieldError,
  FieldGroup,
  FieldLabel,
} from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from "@/components/ui/input-group"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { MediaThumb } from "@/components/shared/media-card"
import { useTx } from "@/hooks/use-tx"
import { formatAmount, parseAmount } from "@/lib/amount"
import { CHAIN_ENV, NATIVE_SYMBOL, requireDeployment } from "@/lib/chain"
import type { SessionUser } from "@/lib/session"
import { decodeTxError, type ErrorMessages } from "@/lib/tx-errors"
import { cn } from "@/lib/utils"
import {
  IMAGE_TYPES,
  MAX_IMAGE_BYTES,
  MAX_VARIANTS,
  prepareLaunchFn,
  recordLaunchFn,
  uploadVariantImageFn,
} from "../functions"
import {
  BackerPriceNote,
  RaiseBreakdown,
  TaxSplit,
  TokenSplit,
} from "../components/economics"
import { pct, useLaunchEconomics } from "../economics"
import { QUOTE_SYMBOL } from "../lib"
import { mineSalt, type MineProgress } from "./mine-salt"
import { Checkbox } from "@/components/ui/checkbox"
import {
  DEFAULT_LICENCE,
  LICENCES,
  RIGHTS_STATEMENT,
  type LicenceId,
} from "../rights"

// Portal ABI + the factory's custom errors so reverts inside newLauncher decode nicely.
const portalAbiWithErrors = [
  ...flapPortalAbi,
  ...characterLauncherFactoryAbi.filter((x) => x.type === "error"),
] as const

const LAUNCH_ERRORS: ErrorMessages = {
  TargetBelowFloor: "Target is below the Portal's minimum",
  TargetTooHigh: "Target is above the 10M USD maximum",
  BadDeadline: "Deadline must be in the future and within 30 days",
  InvalidField: (a) => `Invalid field: ${String(a[0])}`,
}

const MIN_DEADLINE_MIN = CHAIN_ENV === "local" ? 5 : 60
const MAX_DEADLINE_MS = 30 * 24 * 3600 * 1000 - 10 * 60 * 1000

interface Variant {
  id: string
  previewUrl: string
  label: string
  status: "uploading" | "ready" | "error"
  error?: string
  url?: string
  hash?: string
  contentType?: string
}

type StepKey = "manifest" | "meta" | "salt" | "tx" | "persist"
type StepState = "idle" | "active" | "done" | "warn" | "error"

const STEP_LABELS: Record<StepKey, string> = {
  manifest: "Store character manifest",
  meta: "Pin token metadata to Flap IPFS",
  salt: "Mine a salt for a …7777 token address",
  tx: "Create the launcher on the Flap Portal",
  persist: "Save the character page",
}
const STEP_ORDER: Array<StepKey> = ["manifest", "meta", "salt", "tx", "persist"]

function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

const DEADLINE_PRESETS = [
  ...(CHAIN_ENV === "local" ? [{ label: "10 min", ms: 10 * 60 * 1000 }] : []),
  { label: "3 days", ms: 3 * 86400_000 },
  { label: "7 days", ms: 7 * 86400_000 },
  { label: "14 days", ms: 14 * 86400_000 },
  { label: "30 days", ms: MAX_DEADLINE_MS },
]

export function LaunchWizard({ user }: { user: SessionUser }) {
  const deployment = requireDeployment()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const { address: wallet } = useWalletAccount()
  const tx = useTx()

  const [name, setName] = useState("")
  const [symbol, setSymbol] = useState("")
  const [description, setDescription] = useState("")
  const [variants, setVariants] = useState<Array<Variant>>([])
  const [rightsAttested, setRightsAttested] = useState(false)
  const [licence, setLicence] = useState<LicenceId>(DEFAULT_LICENCE)
  const [target, setTarget] = useState("")
  const [deadline, setDeadline] = useState(() =>
    toLocalInput(new Date(Date.now() + 7 * 86400_000))
  )
  const [touched, setTouched] = useState(false)
  const [targetEdited, setTargetEdited] = useState(false)

  const [running, setRunning] = useState(false)
  const [steps, setSteps] = useState<Record<StepKey, StepState>>(
    () => Object.fromEntries(STEP_ORDER.map((k) => [k, "idle"])) as never
  )
  const [stepNote, setStepNote] = useState<Partial<Record<StepKey, string>>>({})
  const [mining, setMining] = useState<MineProgress | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  const econ = useLaunchEconomics()
  const minTarget = econ.minTargetRaise
  const saltFee = useReadContract({
    address: flapAddresses.portal,
    abi: flapPortalAbi,
    functionName: "SALT_LOCK_FEE",
  })
  const bnb = useBalance({ address: wallet })

  useEffect(() => {
    if (!target && minTarget) {
      setTarget(formatAmount(minTarget, { compact: false }).replace(/,/g, ""))
    }
  }, [minTarget, target])

  useEffect(() => () => abortRef.current?.abort(), [])

  // ---------------------------------------------------------------- validation
  const targetWei = parseAmount(target)
  const deadlineMs = new Date(deadline).getTime()
  const errors = useMemo(() => {
    const e: Partial<Record<string, string>> = {}
    if (!name.trim()) e.name = "Give your character a name"
    else if (new TextEncoder().encode(name.trim()).length > 64)
      e.name = "Keep the name under 64 bytes"
    if (!/^[A-Z0-9]{2,10}$/.test(symbol)) e.symbol = "2 to 10 letters or digits"
    if (!description.trim())
      e.description = "Describe the character in a sentence or two"
    if (!variants.length) e.variants = "Add at least one image"
    else if (variants.some((v) => !v.label.trim()))
      e.variants = "Label every variant"
    else if (variants.some((v) => v.status === "error"))
      e.variants = "Remove the images that failed to upload"
    if (!rightsAttested)
      e.rights = "Confirm you hold the rights to this character"
    if (targetWei === null || targetWei <= 0n)
      e.target = "Enter a target in USD"
    else if (minTarget === undefined)
      e.target = "Reading the minimum target from the factory…"
    else if (targetWei < minTarget)
      e.target = `The minimum target is ${formatAmount(minTarget, { compact: false })} ${QUOTE_SYMBOL}. Below it the launch would revert (TargetBelowFloor): the pool slice would not meet the Flap Portal's pool floor.`
    else if (targetWei > econ.maxTarget)
      e.target = `The maximum is ${formatAmount(econ.maxTarget)} ${QUOTE_SYMBOL}`
    if (!Number.isFinite(deadlineMs)) e.deadline = "Pick a deadline"
    else if (deadlineMs < Date.now() + MIN_DEADLINE_MIN * 60_000)
      e.deadline = `At least ${MIN_DEADLINE_MIN} minutes from now`
    else if (deadlineMs > Date.now() + MAX_DEADLINE_MS)
      e.deadline = "At most 30 days from now"
    return e
  }, [
    name,
    symbol,
    description,
    variants,
    rightsAttested,
    targetWei,
    minTarget,
    econ.maxTarget,
    deadlineMs,
  ])
  const creatorShare =
    targetWei !== null && targetWei > 0n
      ? (targetWei * econ.creatorRaiseBps) / 10_000n
      : null
  const uploading = variants.some((v) => v.status === "uploading")
  const valid = Object.keys(errors).length === 0 && !uploading
  const walletMismatch =
    !!wallet && wallet.toLowerCase() !== user.address.toLowerCase()
  const fee = saltFee.data
  const lowGas =
    fee !== undefined && bnb.data && bnb.data.value < fee + 10n ** 15n

  // ---------------------------------------------------------------- images
  async function addFiles(files: FileList | null) {
    if (!files) return
    const room = MAX_VARIANTS - variants.length
    const list = Array.from(files).slice(0, room)
    if (files.length > room) toast.message(`Up to ${MAX_VARIANTS} variants`)
    for (const file of list) {
      const id = crypto.randomUUID()
      const previewUrl = URL.createObjectURL(file)
      const stem = file.name
        .replace(/\.[^.]+$/, "")
        .replace(/[_-]+/g, " ")
        .trim()
      const defaultLabel =
        variants.length + list.indexOf(file) === 0
          ? "Default"
          : /^(img|image|dsc|screenshot|photo)?\s?\d*$/i.test(stem)
            ? ""
            : stem.slice(0, 40)
      let error: string | undefined
      if (!IMAGE_TYPES.includes(file.type as never)) error = "Unsupported type"
      else if (file.size > MAX_IMAGE_BYTES) error = "Larger than 8 MB"
      setVariants((vs) => [
        ...vs,
        {
          id,
          previewUrl,
          label: defaultLabel,
          status: error ? "error" : "uploading",
          error,
        },
      ])
      if (error) continue
      const form = new FormData()
      form.append("file", file)
      uploadVariantImageFn({ data: form })
        .then((r) =>
          setVariants((vs) =>
            vs.map((v) =>
              v.id === id
                ? {
                    ...v,
                    status: "ready",
                    url: r.url,
                    hash: r.hash,
                    contentType: r.contentType,
                  }
                : v
            )
          )
        )
        .catch((err: unknown) =>
          setVariants((vs) =>
            vs.map((v) =>
              v.id === id
                ? {
                    ...v,
                    status: "error",
                    error: err instanceof Error ? err.message : "Upload failed",
                  }
                : v
            )
          )
        )
    }
  }

  function removeVariant(id: string) {
    setVariants((vs) => vs.filter((v) => v.id !== id))
  }
  function makeCover(id: string) {
    setVariants((vs) => {
      const v = vs.find((x) => x.id === id)
      return v ? [v, ...vs.filter((x) => x.id !== id)] : vs
    })
  }

  // ---------------------------------------------------------------- launch pipeline
  const mark = (k: StepKey, s: StepState, note?: string) => {
    setSteps((p) => ({ ...p, [k]: s }))
    if (note !== undefined) setStepNote((p) => ({ ...p, [k]: note }))
  }

  async function launch() {
    setTouched(true)
    if (!valid || targetWei === null || fee === undefined) {
      requestAnimationFrame(() =>
        document
          .querySelector("[data-invalid=true], [data-variants-error]")
          ?.scrollIntoView({ behavior: "smooth", block: "center" })
      )
      return
    }
    setRunning(true)
    setFailure(null)
    setSteps(Object.fromEntries(STEP_ORDER.map((k) => [k, "idle"])) as never)
    setStepNote({})
    let current: StepKey = "manifest"
    try {
      mark("manifest", "active")
      mark("meta", "active") // same server call: manifest first, then the Flap upload
      const prepared = await prepareLaunchFn({
        data: {
          name: name.trim(),
          symbol,
          description: description.trim(),
          variants: variants.map((v) => ({
            label: v.label.trim(),
            url: v.url!,
            hash: v.hash!,
            contentType: v.contentType as (typeof IMAGE_TYPES)[number],
          })),
          rightsAttested: true,
          licence,
        },
      })
      mark("manifest", "done", `keccak ${prepared.manifestHash.slice(0, 10)}…`)
      current = "meta"
      if (prepared.meta) mark("meta", "done", prepared.meta)
      else
        mark(
          "meta",
          "warn",
          `Skipped: ${prepared.metaError ?? "upload failed"}. The token launches without Flap metadata.`
        )

      current = "salt"
      mark("salt", "active")
      abortRef.current = new AbortController()
      const mined = await mineSalt(setMining, abortRef.current.signal)
      setMining(null)
      mark(
        "salt",
        "done",
        `${mined.token} · ${mined.tries.toLocaleString("en-US")} tries`
      )

      current = "tx"
      mark("tx", "active")
      const data = encodeAbiParameters(characterConfigAbiParameters, [
        {
          name: name.trim(),
          symbol,
          meta: prepared.meta,
          manifestHash: prepared.manifestHash,
          manifestURI: prepared.manifestUri,
          targetRaise: targetWei,
          deadline: BigInt(Math.floor(deadlineMs / 1000)),
          salt: mined.salt,
        },
      ])
      const receipt = await tx.send(
        {
          address: flapAddresses.portal,
          abi: portalAbiWithErrors,
          functionName: "newLauncher",
          args: [deployment.characterLauncherFactory, data],
          value: fee,
        },
        {
          pending: "Creating launcher…",
          success: "Launcher created",
          errors: LAUNCH_ERRORS,
          throwOnError: true,
        }
      )
      if (!receipt) throw new Error("Transaction failed")
      const [created] = parseEventLogs({
        abi: characterLauncherFactoryAbi,
        eventName: "CharacterLauncherCreated",
        logs: receipt.logs,
      })
      if (!created)
        throw new Error("No CharacterLauncherCreated event in the receipt")
      const launcher = created.args.launcher
      mark("tx", "done", launcher)

      current = "persist"
      mark("persist", "active")
      await recordLaunchFn({ data: { launcher } }).catch((err: unknown) => {
        // The indexer will still pick it up; the page also reads from chain.
        console.warn("recordLaunch failed", err)
      })
      mark("persist", "done")
      await queryClient.invalidateQueries({ queryKey: ["characters"] })
      void navigate({
        to: "/c/$launcher",
        params: { launcher: launcher.toLowerCase() },
      })
    } catch (err) {
      setMining(null)
      const msg =
        err instanceof DOMException && err.name === "AbortError"
          ? "Cancelled"
          : decodeTxError(err, LAUNCH_ERRORS).message
      mark(current, "error", msg.length > 160 ? `${msg.slice(0, 160)}…` : msg)
      setFailure(msg)
      setRunning(false)
    }
  }

  // The target is checked as you type (the minimum is the one rule people trip over); the rest on submit.
  const show = (k: string) =>
    touched || (k === "target" && targetEdited) ? errors[k] : undefined
  const started = STEP_ORDER.some((k) => steps[k] !== "idle")

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_20rem]">
      <form
        className="flex min-w-0 flex-col gap-10"
        onSubmit={(e) => {
          e.preventDefault()
          void launch()
        }}
      >
        <Section
          n="01"
          title="Character"
          description="The character is the real-world asset behind the token: a piece of IP. Its name and ticker go on-chain, and its description and reference images are fixed in a manifest whose hash the launcher commits."
        >
          <FieldGroup>
            <Field data-invalid={!!show("name")}>
              <FieldLabel htmlFor="name">Name</FieldLabel>
              <Input
                id="name"
                value={name}
                maxLength={64}
                disabled={running}
                onChange={(e) => setName(e.target.value)}
                placeholder="Mochi the Moon Rabbit"
              />
              <FieldError>{show("name")}</FieldError>
            </Field>
            <Field data-invalid={!!show("symbol")}>
              <FieldLabel htmlFor="symbol">Ticker</FieldLabel>
              <InputGroup className="sm:max-w-60">
                <InputGroupAddon>
                  <InputGroupText>$</InputGroupText>
                </InputGroupAddon>
                <InputGroupInput
                  id="symbol"
                  className="font-mono uppercase"
                  value={symbol}
                  maxLength={10}
                  disabled={running}
                  onChange={(e) =>
                    setSymbol(
                      e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "")
                    )
                  }
                  placeholder="MOCHI"
                />
              </InputGroup>
              <FieldError>{show("symbol")}</FieldError>
            </Field>
            <Field data-invalid={!!show("description")}>
              <FieldLabel htmlFor="description">Description</FieldLabel>
              <Textarea
                id="description"
                value={description}
                maxLength={1000}
                rows={4}
                disabled={running}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Who is this character, what do they look like, what is their world? The studio uses this as context for generations."
              />
              <FieldDescription>
                The first line shows in the directory. {description.length}/1000
              </FieldDescription>
              <FieldError>{show("description")}</FieldError>
            </Field>
          </FieldGroup>
        </Section>

        <Section
          n="02"
          title="Variants"
          description="1 to 6 reference images (outfits, poses, expressions). The first one is the cover and the token image. PNG, JPEG, WebP or GIF up to 8 MB."
        >
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
            {variants.map((v, i) => (
              <div
                key={v.id}
                className="flex flex-col gap-2 rounded-lg border bg-card p-2"
              >
                <div className="relative">
                  <MediaThumb
                    src={v.previewUrl}
                    seed={v.id}
                    className="aspect-square w-full rounded-md"
                  />
                  {v.status === "uploading" ? (
                    <div className="absolute inset-0 flex items-center justify-center rounded-md bg-background/60">
                      <Spinner />
                    </div>
                  ) : null}
                  {v.status === "error" ? (
                    <div className="absolute inset-0 flex flex-col items-center justify-center gap-1 rounded-md bg-background/80 p-2 text-center text-xs text-destructive">
                      <AlertCircleIcon className="size-4" />
                      {v.error}
                    </div>
                  ) : null}
                  <div className="absolute top-1.5 left-1.5 flex gap-1">
                    {i === 0 ? <Badge variant="overlay">cover</Badge> : null}
                  </div>
                  <div className="absolute top-1.5 right-1.5 flex gap-1">
                    {i > 0 && v.status === "ready" ? (
                      <Button
                        type="button"
                        size="icon-xs"
                        variant="secondary"
                        aria-label="Use as cover"
                        disabled={running}
                        onClick={() => makeCover(v.id)}
                      >
                        <StarIcon />
                      </Button>
                    ) : null}
                    <Button
                      type="button"
                      size="icon-xs"
                      variant="secondary"
                      aria-label="Remove image"
                      disabled={running}
                      onClick={() => removeVariant(v.id)}
                    >
                      <XIcon />
                    </Button>
                  </div>
                </div>
                <Input
                  aria-label={`Label for image ${i + 1}`}
                  value={v.label}
                  maxLength={40}
                  disabled={running}
                  placeholder="Label, e.g. Winter coat"
                  className="h-7 text-xs"
                  onChange={(e) =>
                    setVariants((vs) =>
                      vs.map((x) =>
                        x.id === v.id ? { ...x, label: e.target.value } : x
                      )
                    )
                  }
                />
              </div>
            ))}
            {variants.length < MAX_VARIANTS ? (
              <label
                className={cn(
                  "flex aspect-square cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border border-dashed bg-card/40 p-4 text-center text-sm text-muted-foreground transition-colors hover:bg-muted/60",
                  running && "pointer-events-none opacity-50",
                  show("variants") && "border-destructive/50"
                )}
              >
                <ImagePlusIcon className="size-5" />
                <span>Add images</span>
                <span className="font-mono text-xs">
                  {variants.length}/{MAX_VARIANTS}
                </span>
                <input
                  type="file"
                  accept={IMAGE_TYPES.join(",")}
                  multiple
                  className="sr-only"
                  onChange={(e) => {
                    void addFiles(e.target.files)
                    e.target.value = ""
                  }}
                />
              </label>
            ) : null}
          </div>
          {show("variants") ? (
            <p data-variants-error className="text-sm text-destructive">
              {show("variants")}
            </p>
          ) : null}
        </Section>

        <Section
          n="03"
          title="Rights"
          description="The character is the real-world asset behind the token. Your declaration and the licence go into the manifest, and your launch transaction commits its hash on-chain: signed by your wallet, fixed for good."
        >
          <div className="flex flex-col gap-4">
            <div
              role="radiogroup"
              aria-label="Licence"
              className="flex flex-col divide-y rounded-lg border"
            >
              {LICENCES.map((l) => (
                <button
                  key={l.id}
                  type="button"
                  role="radio"
                  aria-checked={licence === l.id}
                  disabled={running}
                  onClick={() => setLicence(l.id)}
                  className={cn(
                    "flex items-start gap-3 px-3 py-2.5 text-left outline-none first:rounded-t-lg last:rounded-b-lg focus-visible:ring-2 focus-visible:ring-ring/50",
                    licence === l.id ? "bg-muted/60" : "hover:bg-muted/30"
                  )}
                >
                  <span
                    className={cn(
                      "mt-1 size-3.5 shrink-0 rounded-full border",
                      licence === l.id
                        ? "border-primary bg-primary shadow-[inset_0_0_0_3px_var(--background)]"
                        : "border-input"
                    )}
                  />
                  <span className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-sm font-medium">{l.label}</span>
                    <span className="text-xs text-muted-foreground">
                      {l.text}
                    </span>
                  </span>
                </button>
              ))}
            </div>
            <label
              data-invalid={!!show("rights")}
              className="flex items-start gap-3 text-sm"
            >
              <Checkbox
                className="mt-0.5"
                checked={rightsAttested}
                disabled={running}
                aria-invalid={show("rights") ? true : undefined}
                onCheckedChange={(v) => setRightsAttested(v === true)}
              />
              <span>{RIGHTS_STATEMENT}</span>
            </label>
            {show("rights") ? (
              <p className="text-sm text-destructive">{show("rights")}</p>
            ) : null}
          </div>
        </Section>

        <Section
          n="04"
          title="Funding"
          description="Backers pledge test USD until the target is reached or the deadline passes."
        >
          <FieldGroup>
            <Field data-invalid={!!show("target")}>
              <FieldLabel htmlFor="target">Raise target</FieldLabel>
              <InputGroup className="sm:max-w-72">
                <InputGroupInput
                  id="target"
                  inputMode="decimal"
                  className="font-mono"
                  value={target}
                  disabled={running}
                  onChange={(e) => {
                    setTarget(e.target.value)
                    setTargetEdited(true)
                  }}
                />
                <InputGroupAddon align="inline-end">
                  <InputGroupText className="font-mono">
                    {QUOTE_SYMBOL}
                  </InputGroupText>
                </InputGroupAddon>
              </InputGroup>
              <FieldDescription>
                Minimum{" "}
                <span className="font-mono">
                  {minTarget !== undefined
                    ? formatAmount(minTarget, { compact: false })
                    : "…"}{" "}
                  {QUOTE_SYMBOL}
                </span>
                , read live from the factory: the Flap Portal requires at least{" "}
                <span className="font-mono">
                  {econ.minPoolQuote !== undefined
                    ? formatAmount(econ.minPoolQuote, { compact: false })
                    : "…"}{" "}
                  {QUOTE_SYMBOL}
                </span>{" "}
                in the pool, which gets{" "}
                {econ.poolRaiseBps !== undefined ? pct(econ.poolRaiseBps) : "…"}{" "}
                of the raise (rounded up to a whole 1,000). The pledge that
                reaches the target launches the token in the same transaction.
              </FieldDescription>
              <FieldError>{show("target")}</FieldError>
            </Field>
            <Field data-invalid={!!show("deadline")}>
              <FieldLabel htmlFor="deadline">Deadline</FieldLabel>
              <Input
                id="deadline"
                type="datetime-local"
                className="font-mono sm:max-w-72"
                value={deadline}
                disabled={running}
                onChange={(e) => setDeadline(e.target.value)}
              />
              <div className="flex flex-wrap gap-1.5">
                {DEADLINE_PRESETS.map((p) => (
                  <Button
                    key={p.label}
                    type="button"
                    size="xs"
                    variant="outline"
                    disabled={running}
                    onClick={() =>
                      setDeadline(toLocalInput(new Date(Date.now() + p.ms)))
                    }
                  >
                    {p.label}
                  </Button>
                ))}
              </div>
              <FieldDescription>
                Up to 30 days. If the target is not reached by then, backers
                refund themselves from the character page.
              </FieldDescription>
              <FieldError>{show("deadline")}</FieldError>
            </Field>
          </FieldGroup>
        </Section>

        <Section
          n="05"
          title="Economics"
          description="Fixed on-chain before the first pledge: nobody, including you, can change where the money goes."
        >
          <div className="flex flex-col gap-6">
            <div className="flex flex-col gap-2">
              <h3 className="text-sm font-medium">
                Where the{" "}
                <span className="font-mono">
                  {targetWei ? formatAmount(targetWei, { compact: false }) : "—"}{" "}
                  {QUOTE_SYMBOL}
                </span>{" "}
                raise goes
              </h3>
              <RaiseBreakdown
                target={targetWei !== null && targetWei > 0n ? targetWei : null}
                economics={econ}
              />
            </div>
            <div className="rounded-lg border bg-card p-3">
              <BackerPriceNote
                target={targetWei !== null && targetWei > 0n ? targetWei : null}
                economics={econ}
              />
            </div>
            <TokenSplit economics={econ} />
            <TaxSplit economics={econ} />
          </div>
        </Section>

        <Section
          n="06"
          title="Launch"
          description="One transaction from your wallet. You stay the creator of record."
        >
          <div className="flex flex-col gap-4">
            <dl className="divide-y rounded-lg border bg-card text-sm">
              <Row
                k="Creator"
                v={<span className="font-mono">{user.address}</span>}
              />
              <Row
                k="Salt lock fee"
                v={
                  <span className="font-mono">
                    {fee !== undefined
                      ? `${formatEther(fee)} ${NATIVE_SYMBOL}`
                      : "…"}
                  </span>
                }
                hint="Paid to the Flap Portal to reserve the token address"
              />
              <Row
                k="Token address"
                v={<span className="font-mono">0x…7777</span>}
                hint="Mined in your browser before signing"
              />
            </dl>
            {walletMismatch ? (
              <Alert>
                <InfoIcon />
                <AlertTitle>Different wallet connected</AlertTitle>
                <AlertDescription>
                  You are signed in as {user.address.slice(0, 8)}… but the
                  wallet is {wallet?.slice(0, 8)}…. The connected wallet becomes
                  the creator.
                </AlertDescription>
              </Alert>
            ) : null}
            {lowGas ? (
              <Alert variant="destructive">
                <AlertCircleIcon />
                <AlertTitle>Not enough {NATIVE_SYMBOL}</AlertTitle>
                <AlertDescription>
                  You need the salt lock fee plus gas in {NATIVE_SYMBOL}.
                </AlertDescription>
              </Alert>
            ) : null}

            {started ? (
              <ol
                className="flex flex-col gap-0 rounded-lg border bg-card"
                aria-live="polite"
              >
                {STEP_ORDER.map((k, i) => (
                  <StepRow
                    key={k}
                    index={i + 1}
                    label={STEP_LABELS[k]}
                    state={steps[k]}
                    note={
                      k === "salt" && mining
                        ? `${mining.tries.toLocaleString("en-US")} tries · ${mining.rate.toLocaleString("en-US")}/s`
                        : k === "tx" && steps.tx === "active"
                          ? tx.status === "signing"
                            ? "Confirm in your wallet"
                            : tx.status === "confirming"
                              ? "Waiting for confirmation"
                              : "Simulating"
                          : stepNote[k]
                    }
                  />
                ))}
              </ol>
            ) : null}

            {failure ? (
              <p className="text-sm text-destructive">
                Launch stopped: {failure}. Nothing after the failed step was
                sent; you can retry.
              </p>
            ) : null}

            <div className="flex flex-wrap items-center gap-3">
              <Button
                type="submit"
                size="xl"
                disabled={running || uploading || !wallet || !!lowGas}
              >
                {running ? (
                  <>
                    <Spinner data-icon="inline-start" />
                    Launching…
                  </>
                ) : failure ? (
                  <>
                    <RotateCcwIcon data-icon="inline-start" />
                    Retry launch
                  </>
                ) : (
                  <>
                    Launch character
                    <ArrowRightIcon data-icon="inline-end" />
                  </>
                )}
              </Button>
              {running && steps.salt === "active" ? (
                <Button
                  type="button"
                  variant="ghost"
                  onClick={() => abortRef.current?.abort()}
                >
                  Cancel
                </Button>
              ) : null}
              {touched && !valid && !running ? (
                <span className="text-sm text-muted-foreground">
                  {uploading
                    ? "Waiting for uploads…"
                    : "Fix the highlighted fields first."}
                </span>
              ) : null}
            </div>
          </div>
        </Section>
      </form>

      <aside className="flex flex-col gap-6 lg:sticky lg:top-20 lg:self-start">
        <div className="flex flex-col gap-3 rounded-lg border bg-card p-4">
          <span className="text-xs text-muted-foreground">Preview</span>
          <div className="flex items-center gap-3">
            <MediaThumb
              src={variants[0]?.previewUrl}
              seed={symbol || "new"}
              label={symbol.slice(0, 2) || "?"}
              className="size-12 shrink-0 rounded-md"
            />
            <div className="flex min-w-0 flex-col">
              <span className="truncate text-sm font-medium">
                {name || "Untitled character"}
              </span>
              <span className="font-mono text-xs text-muted-foreground">
                ${symbol || "TICKER"}
              </span>
            </div>
          </div>
          <p className="line-clamp-2 text-sm text-muted-foreground">
            {description || "Description shows here."}
          </p>
          <div className="flex items-baseline justify-between border-t pt-3 text-sm">
            <span className="text-muted-foreground">Target</span>
            <span className="font-mono">
              {targetWei ? formatAmount(targetWei) : "—"} {QUOTE_SYMBOL}
            </span>
          </div>
          <div className="flex items-baseline justify-between text-sm">
            <span className="text-muted-foreground">Deadline</span>
            <span className="font-mono text-xs">
              {Number.isFinite(deadlineMs)
                ? new Date(deadlineMs).toLocaleString("en-US", {
                    dateStyle: "medium",
                    timeStyle: "short",
                  })
                : "—"}
            </span>
          </div>
        </div>
        {creatorShare !== null ? (
          <div className="flex flex-col gap-1.5 rounded-lg border bg-card p-4 text-sm">
            <div className="flex items-baseline justify-between gap-2">
              <span className="text-muted-foreground">You receive at launch</span>
              <span className="font-mono">
                {formatAmount(creatorShare, { maxFractionDigits: 2 })}{" "}
                {QUOTE_SYMBOL}
              </span>
            </div>
            <p className="text-xs text-muted-foreground">
              {pct(econ.creatorRaiseBps)} of the raise, paid in the launch
              transaction, then a share of every trade&apos;s tax.
            </p>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">
          Missed target: nothing launches and every backer can refund their full
          pledge after the deadline.
        </p>
      </aside>
    </div>
  )
}

function Section({
  n,
  title,
  description,
  children,
}: {
  n: string
  title: string
  description?: string
  children: React.ReactNode
}) {
  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <div className="flex items-baseline gap-2">
          <span className="font-mono text-xs text-muted-foreground">{n}</span>
          <h2 className="text-base font-medium tracking-tight">{title}</h2>
        </div>
        {description ? (
          <p className="max-w-xl text-sm text-muted-foreground">
            {description}
          </p>
        ) : null}
      </div>
      {children}
    </section>
  )
}

function Row({ k, v, hint }: { k: string; v: React.ReactNode; hint?: string }) {
  return (
    <div className="flex flex-col gap-0.5 px-3 py-2.5 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
      <div className="flex flex-col">
        <dt>{k}</dt>
        {hint ? (
          <span className="text-xs text-muted-foreground">{hint}</span>
        ) : null}
      </div>
      <dd className="min-w-0 truncate text-xs sm:text-sm">{v}</dd>
    </div>
  )
}

function StepRow({
  index,
  label,
  state,
  note,
}: {
  index: number
  label: string
  state: StepState
  note?: string
}) {
  return (
    <li className="flex items-start gap-3 border-b px-3 py-2.5 last:border-b-0">
      <span
        className={cn(
          "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border font-mono text-[0.65rem]",
          state === "done" && "border-success/30 bg-success/10 text-success",
          state === "active" && "border-primary/30 text-primary",
          state === "warn" && "border-warning/30 bg-warning/10 text-warning",
          state === "error" &&
            "border-destructive/30 bg-destructive/10 text-destructive",
          state === "idle" && "text-muted-foreground"
        )}
      >
        {state === "done" ? (
          <CheckIcon className="size-3" />
        ) : state === "active" ? (
          <Spinner className="size-3" />
        ) : state === "error" ? (
          <XIcon className="size-3" />
        ) : state === "warn" ? (
          "!"
        ) : (
          index
        )}
      </span>
      <div className="flex min-w-0 flex-col">
        <span
          className={cn("text-sm", state === "idle" && "text-muted-foreground")}
        >
          {label}
        </span>
        {note ? (
          <span
            className={cn(
              "font-mono text-xs break-all text-muted-foreground",
              state === "error" && "text-destructive",
              state === "warn" && "text-warning"
            )}
          >
            {note}
          </span>
        ) : null}
      </div>
    </li>
  )
}
