// Character picker (popover with search) for the studio.
import { useEffect, useState } from "react"
import { useQuery } from "@tanstack/react-query"
import {
  CheckIcon,
  ChevronsUpDownIcon,
  SearchIcon,
  UsersIcon,
} from "lucide-react"
import { Badge } from "@/components/ui/badge"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { Skeleton } from "@/components/ui/skeleton"
import { MediaThumb } from "@/components/shared/media-card"
import { cn } from "@/lib/utils"
import { studioCharactersQuery } from "../functions"
import type { StudioCharacter } from "../types"

function useDebounced<T>(value: T, ms = 200) {
  const [v, setV] = useState(value)
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms)
    return () => clearTimeout(t)
  }, [value, ms])
  return v
}

export function CharacterPicker({
  value,
  loading,
  onChange,
}: {
  value: StudioCharacter | null
  loading?: boolean
  onChange: (c: StudioCharacter) => void
}) {
  const [open, setOpen] = useState(false)
  const [q, setQ] = useState("")
  const dq = useDebounced(q)
  const list = useQuery({
    ...studioCharactersQuery(dq),
    enabled: open || !value,
  })

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="flex w-full items-center gap-3 rounded-lg border bg-background p-2 text-left transition-colors outline-none hover:bg-muted/60 focus-visible:ring-3 focus-visible:ring-ring aria-expanded:bg-muted/60"
          aria-label="Choose character"
        >
          {loading ? (
            <>
              <Skeleton className="size-10 rounded-md" />
              <Skeleton className="h-4 w-32" />
            </>
          ) : value ? (
            <>
              <MediaThumb
                src={value.coverUrl}
                seed={value.launcher}
                label={value.symbol.slice(0, 1)}
                className="size-10 shrink-0 rounded-md"
              />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-sm font-medium">
                  {value.name}
                </span>
                <span className="font-mono text-xs text-muted-foreground">
                  ${value.symbol} · {value.variants.length} refs
                </span>
              </span>
            </>
          ) : (
            <>
              <span className="flex size-10 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
                <UsersIcon className="size-4" />
              </span>
              <span className="flex-1 text-sm text-muted-foreground">
                Choose a character
              </span>
            </>
          )}
          <ChevronsUpDownIcon className="size-4 shrink-0 text-muted-foreground" />
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="w-(--radix-popover-trigger-width) min-w-72 gap-2 p-2"
      >
        <InputGroup>
          <InputGroupAddon>
            <SearchIcon />
          </InputGroupAddon>
          <InputGroupInput
            autoFocus
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search name or ticker"
            aria-label="Search characters"
          />
        </InputGroup>
        <div className="-mx-1 max-h-72 overflow-y-auto" role="listbox">
          {list.isPending ? (
            <div className="flex flex-col gap-1 p-1">
              {Array.from({ length: 4 }).map((_, i) => (
                <Skeleton key={i} className="h-11 w-full" />
              ))}
            </div>
          ) : list.isError ? (
            <p className="p-3 text-sm text-destructive">{list.error.message}</p>
          ) : !list.data?.length ? (
            <p className="p-3 text-sm text-muted-foreground">
              {dq
                ? "No characters match."
                : "No characters yet. Launch one first."}
            </p>
          ) : (
            list.data.map((c) => {
              const disabled = c.variants.length === 0
              const selected = value?.launcher === c.launcher
              return (
                <button
                  key={c.launcher}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  disabled={disabled}
                  onClick={() => {
                    onChange(c)
                    setOpen(false)
                  }}
                  className={cn(
                    "flex w-full items-center gap-2.5 rounded-md px-2 py-1.5 text-left outline-none hover:bg-muted focus-visible:bg-muted disabled:opacity-50",
                    selected && "bg-muted"
                  )}
                >
                  <MediaThumb
                    src={c.coverUrl}
                    seed={c.launcher}
                    label={c.symbol.slice(0, 1)}
                    className="size-8 shrink-0 rounded-md"
                  />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate text-sm">{c.name}</span>
                    <span className="font-mono text-xs text-muted-foreground">
                      ${c.symbol}
                      {disabled ? " · no references" : ""}
                    </span>
                  </span>
                  {c.status === "funding" ? (
                    <Badge variant="accent">funding</Badge>
                  ) : null}
                  {selected ? (
                    <CheckIcon className="size-4 text-primary" />
                  ) : null}
                </button>
              )
            })
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}
