// Owner: agent S. The composer's funding block: the character's studio budget, today's drop
// rate, and why the viewer can or cannot prompt (with what is left of today's allowance).
import { Link } from "@tanstack/react-router"
import { InfoIcon, LockIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Progress } from "@/components/ui/progress"
import { Skeleton } from "@/components/ui/skeleton"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip"
import { cn } from "@/lib/utils"
import {
  CREATOR_DAILY_ALLOWANCE_USD,
  HOLDER_MIN_TOKENS,
  USER_DAILY_ALLOWANCE_USD,
} from "../config"
import type { StudioStatusDto } from "../types"
import { usdLabel } from "./format"

const ROLE_LABEL = {
  creator: "Creator",
  backer: "Backer",
  holder: "Holder",
} as const

function Row({
  label,
  children,
  hint,
}: {
  label: React.ReactNode
  children: React.ReactNode
  hint?: React.ReactNode
}) {
  return (
    <div className="flex items-center justify-between gap-3 text-sm">
      <span className="flex min-w-0 items-center gap-1 whitespace-nowrap text-muted-foreground">
        {label}
        {hint ? (
          <Tooltip>
            <TooltipTrigger asChild>
              <button
                type="button"
                aria-label="More info"
                className="text-muted-foreground/70"
              >
                <InfoIcon className="size-3.5" />
              </button>
            </TooltipTrigger>
            <TooltipContent className="max-w-64">{hint}</TooltipContent>
          </Tooltip>
        ) : null}
      </span>
      <span className="shrink-0 font-mono whitespace-nowrap tabular-nums">
        {children}
      </span>
    </div>
  )
}

export function StudioAccess({
  status,
  loading,
  cost,
}: {
  status: StudioStatusDto | null | undefined
  loading?: boolean
  /** Cost of the request being composed (USD base units). */
  cost: bigint
}) {
  if (loading)
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    )
  if (!status) return null
  const t = status.today
  const me = status.me
  const used = me ? BigInt(me.usedToday) : 0n
  const allowance = me ? BigInt(me.allowance) : 0n
  const pct = allowance > 0n ? Number((used * 100n) / allowance) : 0
  const remaining = me ? BigInt(me.remaining) : 0n
  const short = !!me?.role && remaining < cost

  return (
    <div className="flex flex-col gap-2.5">
      <Row
        label="Cost"
        hint="Charged at provider cost to the character's on-chain studio budget. Failed generations are not charged."
      >
        {usdLabel(cost)}
      </Row>
      {status.launched ? (
        <Row
          label="Studio budget"
          hint={`10% of the raise and 10% of trading tax fund each character's studio. Spendable now = on-chain budget minus spend not yet drawn.`}
        >
          {usdLabel(status.budget.available, 2)}
        </Row>
      ) : null}
      {t ? (
        <Row label="Drops">
          {t.dropsPerDay
            ? `${t.dropsPerDay}/day${t.videosPerDay ? ` · ${t.videosPerDay} video` : ""}`
            : "paused"}
        </Row>
      ) : null}
      {me?.role ? (
        <div className="flex flex-col gap-1.5">
          <Row
            label={
              <>
                Allowance today
                <Badge
                  variant={me.role === "creator" ? "accent" : "muted"}
                  className="ml-1"
                >
                  {ROLE_LABEL[me.role]}
                </Badge>
              </>
            }
            hint={`Backers and holders of ${HOLDER_MIN_TOKENS.toLocaleString("en-US")}+ tokens get $${USER_DAILY_ALLOWANCE_USD} a day per character, the creator $${CREATOR_DAILY_ALLOWANCE_USD}. Resets at 00:00 UTC.`}
          >
            <span className={cn(short && "text-destructive")}>
              {usdLabel(me.remaining, 3)}
            </span>
            <span className="text-muted-foreground">
              {" "}
              / {usdLabel(me.allowance, 2)}
            </span>
          </Row>
          <Progress value={pct} className="h-1" aria-label="Allowance used" />
        </div>
      ) : null}
      {status.block && status.block !== "signed_out" ? (
        <div className="flex items-start gap-2 rounded-lg bg-muted/70 px-3 py-2 text-xs">
          <LockIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
          <div className="flex flex-col gap-1.5">
            <span className="text-muted-foreground">{status.blockMessage}</span>
            {status.block === "not_eligible" ? (
              <Button
                size="xs"
                variant="outline"
                className="self-start"
                asChild
              >
                <Link to="/c/$launcher" params={{ launcher: status.launcher }}>
                  Get ${status.symbol}
                </Link>
              </Button>
            ) : null}
          </div>
        </div>
      ) : short && !status.block ? (
        <div className="flex items-start gap-2 rounded-lg bg-muted/70 px-3 py-2 text-xs text-muted-foreground">
          <LockIcon className="mt-0.5 size-3.5 shrink-0" />
          Not enough allowance left today for this{" "}
          {cost > 10n ** 17n ? "video" : "image"} ({usdLabel(cost)}). Try an
          image or the Fast model, or come back after 00:00 UTC.
        </div>
      ) : null}
    </div>
  )
}
