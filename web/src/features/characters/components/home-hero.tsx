// Owner: agent C. Explore: hero with live figures, character directory, how it works.
import { useState } from "react"
import { Link, useNavigate } from "@tanstack/react-router"
import { ArrowRightIcon, SearchIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Progress } from "@/components/ui/progress"
import { ListRow, ListRows } from "@/components/shared/list-row"
import { StatTile } from "@/components/shared/stat-tile"
import { formatAmount, percentOf } from "@/lib/amount"
import { formatPrice, marketCap } from "../lib"
import type { CharacterListItem, DirectoryStats } from "../types"
import { StatusBadge } from "./common"

export function HomeHero({
  initialQuery = "",
  stats,
  loading,
}: {
  initialQuery?: string
  stats?: DirectoryStats
  loading?: boolean
}) {
  const navigate = useNavigate()
  const [q, setQ] = useState(initialQuery)
  return (
    <section className="flex flex-col items-center gap-6 pt-6 pb-4 text-center sm:pt-12">
      <Badge variant="muted" className="font-mono">
        Character IP as an RWA · Flap Pool Launch · BNB Chain
      </Badge>
      <h1 className="max-w-2xl text-3xl font-medium tracking-[-0.03em] text-balance sm:text-[2.6rem] sm:leading-[1.1]">
        Launch characters. Let fans fund, create and earn.
      </h1>
      <p className="max-w-xl text-sm text-pretty text-muted-foreground sm:text-base">
        Each character is a real-world asset: a piece of IP whose identity
        is committed on-chain. Fans pledge to launch its token, generate
        images and video with it, and win missions paid from its vault.
      </p>
      <form
        className="w-full max-w-xl"
        onSubmit={(e) => {
          e.preventDefault()
          void navigate({
            to: "/",
            search: (prev) => ({ ...prev, q: q.trim() || undefined }),
          })
        }}
      >
        <InputGroup className="h-11 bg-card">
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Find a character, ticker or creator address"
            aria-label="Search characters"
          />
          <InputGroupAddon align="inline-end">
            <InputGroupButton type="submit" variant="default" size="sm">
              Search
            </InputGroupButton>
          </InputGroupAddon>
        </InputGroup>
      </form>
      <div className="grid w-full max-w-2xl grid-cols-2 gap-6 pt-4 sm:grid-cols-4">
        <StatTile
          label="Characters"
          value={stats ? stats.characters.toLocaleString("en-US") : "—"}
          hint={stats ? `${stats.funding} funding` : undefined}
          loading={loading}
          className="items-center"
        />
        <StatTile
          label="Live tokens"
          value={stats ? stats.live.toLocaleString("en-US") : "—"}
          hint="on PancakeSwap V2"
          loading={loading}
          className="items-center"
        />
        <StatTile
          label="Pledged"
          value={
            stats ? formatAmount(stats.pledged, { maxFractionDigits: 0 }) : "—"
          }
          hint={
            stats
              ? `USD · ${stats.backers.toLocaleString("en-US")} backers`
              : "USD"
          }
          loading={loading}
          className="items-center"
        />
        <StatTile
          label="Volume"
          value={
            stats ? formatAmount(stats.volume, { maxFractionDigits: 0 }) : "—"
          }
          hint="USD traded"
          loading={loading}
          className="items-center"
        />
      </div>
    </section>
  )
}

export function CharacterDirectory({
  items,
}: {
  items: ReadonlyArray<CharacterListItem>
}) {
  return (
    <ListRows>
      {items.map((c) => {
        const raised = BigInt(c.raised)
        const target = BigInt(c.target)
        const pct = percentOf(raised, target)
        const firstLine = c.description.split("\n")[0]
        return (
          <ListRow
            key={c.launcher}
            link={{ to: "/c/$launcher", params: { launcher: c.launcher } }}
            thumb={{
              src: c.coverUrl,
              seed: c.launcher,
              label: c.symbol.slice(0, 2),
            }}
            title={c.name}
            mono={`$${c.symbol}`}
            badge={<StatusBadge status={c.status} />}
            description={
              c.status === "funding" ? (
                <span className="flex items-center gap-3">
                  <span className="truncate">{firstLine}</span>
                  <Progress
                    value={pct}
                    className="hidden w-24 shrink-0 sm:block"
                  />
                </span>
              ) : (
                firstLine
              )
            }
            metrics={
              c.status === "launched"
                ? [
                    {
                      label: "price, USD",
                      value: formatPrice(c.priceE18),
                    },
                    {
                      label: "mcap",
                      value: formatAmount(marketCap(c.priceE18), {
                        maxFractionDigits: 0,
                      }),
                      hideOnMobile: true,
                    },
                    {
                      label: "backers",
                      value: c.backerCount.toLocaleString("en-US"),
                      hideOnMobile: true,
                    },
                  ]
                : [
                    {
                      label: `of ${formatAmount(target, { maxFractionDigits: 0 })} USD`,
                      value: formatAmount(raised, { maxFractionDigits: 0 }),
                      tone: c.status === "failed" ? "muted" : "default",
                    },
                    {
                      label: c.status === "failed" ? "ended" : "raised",
                      value: `${pct.toFixed(0)}%`,
                      hideOnMobile: true,
                      tone: c.status === "failed" ? "muted" : "default",
                    },
                    {
                      label: "backers",
                      value: c.backerCount.toLocaleString("en-US"),
                      hideOnMobile: true,
                    },
                  ]
            }
          />
        )
      })}
    </ListRows>
  )
}

const STEPS = [
  ["01", "Launch", "Name, ticker, variant images and a funding target."],
  [
    "02",
    "Fund",
    "Fans pledge at the opening pool price. At target, a tax token and DEX pool go live in the same transaction.",
  ],
  [
    "03",
    "Create",
    "AI images and video of the character, paid from its on-chain studio budget.",
  ],
  [
    "04",
    "Missions",
    "Part of the raise, a share of every trade and 25% of supply pay people who post it on X.",
  ],
] as const

export function HowItWorks() {
  return (
    <div className="grid gap-px overflow-hidden rounded-lg border bg-border sm:grid-cols-2 lg:grid-cols-4">
      {STEPS.map(([n, title, body]) => (
        <div key={n} className="flex flex-col gap-1.5 bg-card p-4">
          <span className="font-mono text-xs text-muted-foreground">{n}</span>
          <h3 className="text-sm font-medium">{title}</h3>
          <p className="text-sm text-muted-foreground">{body}</p>
        </div>
      ))}
    </div>
  )
}

export function LaunchCallout() {
  return (
    <div className="flex flex-col gap-4 rounded-lg border bg-card p-5 sm:flex-row sm:items-center sm:justify-between">
      <div className="flex flex-col gap-1">
        <h2 className="text-base font-medium">Have a character of your own?</h2>
        <p className="text-sm text-muted-foreground">
          Set a target, upload its variants, and let backers launch the token.
        </p>
      </div>
      <Button asChild>
        <Link to="/launch">
          Start a launch
          <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </Button>
    </div>
  )
}
