// Owner: agent E. Creator: open a mission from the vault's free budget.
import { useQueryClient } from "@tanstack/react-query"
import { PlusIcon } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import type { Address } from "viem"
import { missionVaultAbi } from "@/contracts"
import { formatLocalTime } from "@/components/shared/time"
import { TokenAmount } from "@/components/shared/token-amount"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Spinner } from "@/components/ui/spinner"
import { Textarea } from "@/components/ui/textarea"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { useTx } from "@/hooks/use-tx"
import { formatAmount, parseAmount } from "@/lib/amount"
import { KPI_LABEL, KPIS, QUOTE_SYMBOL, type MissionKpi } from "../lib"
import { createMissionMetadataFn } from "../functions"
import type { VaultBudget } from "./vault-budget"

const DURATIONS: Array<{ label: string; seconds: number }> = [
  { label: "3 min", seconds: 180 },
  { label: "1 h", seconds: 3600 },
  { label: "1 day", seconds: 86_400 },
  { label: "3 days", seconds: 3 * 86_400 },
  { label: "7 days", seconds: 7 * 86_400 },
  { label: "30 days", seconds: 30 * 86_400 },
]
const MAX_DURATION = 90 * 86_400

const CREATE_ERRORS = {
  InsufficientQuoteBudget: "Not enough free USD in the vault",
  InsufficientTokenBudget: "Not enough free tokens in the vault",
  MissionTokenCapExceeded: "Token reward is above the 5% per-mission cap",
  BadDeadline: "Deadline must be in the future and within 90 days",
  EmptyReward: "Set a USD or token reward",
  NotCreator: "Only the character's creator can open missions",
}

function toLocalInput(d: Date) {
  const pad = (n: number) => String(n).padStart(2, "0")
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`
}

export function CreateMissionForm({
  vault,
  symbol,
  budget,
  onCreated,
}: {
  vault: Address
  symbol: string
  budget: VaultBudget
  onCreated?: () => void
}) {
  const qc = useQueryClient()
  const tx = useTx()
  const [title, setTitle] = useState("")
  const [description, setDescription] = useState("")
  const [kpi, setKpi] = useState<MissionKpi>("views")
  const [tags, setTags] = useState(symbol ? `#${symbol}` : "")
  const [usd, setUsd] = useState("")
  const [tokens, setTokens] = useState("")
  const [durationS, setDurationS] = useState<number | null>(7 * 86_400)
  const [custom, setCustom] = useState("")
  const [busy, setBusy] = useState(false)
  const [touched, setTouched] = useState(false)

  const usdAmt = usd.trim() ? parseAmount(usd) : 0n
  const tokAmt = tokens.trim() ? parseAmount(tokens) : 0n
  const tokenCap =
    budget.maxTokenReward !== undefined && budget.freeTokens !== undefined
      ? budget.maxTokenReward < budget.freeTokens
        ? budget.maxTokenReward
        : budget.freeTokens
      : undefined
  const deadline =
    durationS !== null
      ? Math.floor(Date.now() / 1000) + durationS
      : custom
        ? Math.floor(new Date(custom).getTime() / 1000)
        : NaN
  const hashtags = tags
    .split(/[\s,]+/)
    .map((t) => t.trim())
    .filter(Boolean)

  const errors: Partial<Record<"title" | "usd" | "tokens" | "deadline" | "reward" | "tags", string>> = {}
  if (title.trim().length < 3) errors.title = "At least 3 characters"
  if (usdAmt === null) errors.usd = "Invalid amount"
  else if (budget.freeQuote !== undefined && usdAmt > budget.freeQuote) errors.usd = "More than the free USD budget"
  if (tokAmt === null) errors.tokens = "Invalid amount"
  else if (tokenCap !== undefined && tokAmt > tokenCap) errors.tokens = "Above the per-mission cap / free tokens"
  if (usdAmt === 0n && tokAmt === 0n) errors.reward = "Set a USD or token reward"
  const nowS = Date.now() / 1000
  if (!Number.isFinite(deadline) || deadline < nowS + 60) errors.deadline = "At least a minute from now"
  else if (deadline > nowS + MAX_DURATION - 60) errors.deadline = "At most 90 days"
  if (hashtags.length > 5 || hashtags.some((t) => !/^#?[A-Za-z0-9_]{1,40}$/.test(t)))
    errors.tags = "Up to 5 hashtags, letters/digits/_ only"
  const valid = Object.keys(errors).length === 0

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setTouched(true)
    if (!valid || usdAmt === null || tokAmt === null) return
    setBusy(true)
    try {
      const { uri } = await createMissionMetadataFn({
        data: { vault, title: title.trim(), description: description.trim(), kpi, hashtags },
      })
      // Recompute the deadline at send time for duration presets.
      const dl = durationS !== null ? Math.floor(Date.now() / 1000) + durationS : deadline
      const receipt = await tx.send(
        {
          address: vault,
          abi: missionVaultAbi,
          functionName: "createMission",
          args: [usdAmt, tokAmt, BigInt(dl), uri],
        },
        { pending: "Opening mission…", success: "Mission is live", errors: CREATE_ERRORS }
      )
      if (receipt) {
        setTitle("")
        setDescription("")
        setUsd("")
        setTokens("")
        setTouched(false)
        await budget.refetch()
        // The indexer picks the mission up within a few seconds.
        setTimeout(() => void qc.invalidateQueries({ queryKey: ["missions"] }), 3000)
        onCreated?.()
      }
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not create the mission")
    } finally {
      setBusy(false)
    }
  }

  const show = (k: keyof typeof errors) => (touched ? errors[k] : undefined)
  return (
    <form onSubmit={submit} className="flex flex-col gap-5">
      <FieldGroup className="gap-4">
        <Field data-invalid={!!show("title")}>
          <FieldLabel htmlFor={`t-${vault}`}>Title</FieldLabel>
          <Input
            id={`t-${vault}`}
            value={title}
            maxLength={120}
            onChange={(e) => setTitle(e.target.value)}
            placeholder={`Most views for a post featuring ${symbol ? `$${symbol}` : "the character"}`}
          />
          <FieldError>{show("title")}</FieldError>
        </Field>
        <Field>
          <FieldLabel htmlFor={`d-${vault}`}>Brief</FieldLabel>
          <Textarea
            id={`d-${vault}`}
            value={description}
            maxLength={2000}
            onChange={(e) => setDescription(e.target.value)}
            placeholder="What should the post show? Any rules (original art, no reposts…)?"
          />
        </Field>
        <Field>
          <FieldLabel>Ranked by</FieldLabel>
          <ToggleGroup
            type="single"
            variant="outline"
            size="sm"
            value={kpi}
            onValueChange={(v) => v && setKpi(v as MissionKpi)}
            className="flex-wrap"
          >
            {KPIS.map((k) => (
              <ToggleGroupItem key={k} value={k}>
                {KPI_LABEL[k]}
              </ToggleGroupItem>
            ))}
          </ToggleGroup>
        </Field>
        <Field data-invalid={!!show("tags")}>
          <FieldLabel htmlFor={`h-${vault}`}>Suggested hashtags</FieldLabel>
          <Input id={`h-${vault}`} value={tags} onChange={(e) => setTags(e.target.value)} className="font-mono" />
          <FieldError>{show("tags")}</FieldError>
        </Field>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field data-invalid={!!show("usd")}>
            <FieldLabel htmlFor={`u-${vault}`}>USD reward</FieldLabel>
            <Input
              id={`u-${vault}`}
              inputMode="decimal"
              value={usd}
              onChange={(e) => setUsd(e.target.value)}
              placeholder="0"
              className="font-mono"
            />
            <FieldDescription>
              free <TokenAmount value={budget.freeQuote ?? null} maxFractionDigits={2} symbol={QUOTE_SYMBOL} />{" "}
              {budget.freeQuote ? (
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => setUsd(formatAmount(budget.freeQuote, { compact: false, maxFractionDigits: 18 }).replace(/,/g, ""))}
                >
                  max
                </button>
              ) : null}
            </FieldDescription>
            <FieldError>{show("usd")}</FieldError>
          </Field>
          <Field data-invalid={!!show("tokens")}>
            <FieldLabel htmlFor={`k-${vault}`}>{symbol || "Token"} reward</FieldLabel>
            <Input
              id={`k-${vault}`}
              inputMode="decimal"
              value={tokens}
              onChange={(e) => setTokens(e.target.value)}
              placeholder="0"
              className="font-mono"
            />
            <FieldDescription>
              max <TokenAmount value={tokenCap ?? null} /> per mission{" "}
              {tokenCap ? (
                <button
                  type="button"
                  className="text-primary hover:underline"
                  onClick={() => setTokens(formatAmount(tokenCap, { compact: false, maxFractionDigits: 18 }).replace(/,/g, ""))}
                >
                  max
                </button>
              ) : null}
            </FieldDescription>
            <FieldError>{show("tokens")}</FieldError>
          </Field>
        </div>
        <Field data-invalid={!!show("deadline")}>
          <FieldLabel>Deadline</FieldLabel>
          <div className="flex flex-wrap gap-1.5">
            {DURATIONS.map((d) => (
              <Button
                key={d.seconds}
                type="button"
                size="sm"
                variant={durationS === d.seconds ? "secondary" : "ghost"}
                onClick={() => setDurationS(d.seconds)}
              >
                {d.label}
              </Button>
            ))}
            <Input
              type="datetime-local"
              value={durationS === null ? custom : ""}
              min={toLocalInput(new Date(Date.now() + 120_000))}
              max={toLocalInput(new Date(Date.now() + (MAX_DURATION - 3600) * 1000))}
              onChange={(e) => {
                setCustom(e.target.value)
                setDurationS(null)
              }}
              className="h-7 w-auto font-mono text-xs"
              aria-label="Custom deadline"
            />
          </div>
          <FieldDescription>
            {Number.isFinite(deadline) ? `Ends ${formatLocalTime(deadline * 1000)}` : "Pick a deadline"} · up to
            90 days
          </FieldDescription>
          <FieldError>{show("deadline")}</FieldError>
        </Field>
      </FieldGroup>
      {touched && errors.reward ? <p className="text-sm text-destructive">{errors.reward}</p> : null}
      <div className="flex justify-end">
        <Button type="submit" disabled={busy || tx.isPending || budget.isLoading}>
          {busy ? <Spinner data-icon="inline-start" /> : <PlusIcon data-icon="inline-start" />}
          {tx.status === "signing" ? "Confirm in wallet…" : tx.status === "confirming" ? "Opening…" : "Open mission"}
        </Button>
      </div>
    </form>
  )
}
