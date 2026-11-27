import { useEffect, useRef, useState } from "react"
import { useNavigate } from "@tanstack/react-router"
import { SearchIcon } from "lucide-react"
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from "@/components/ui/input-group"
import { Kbd } from "@/components/ui/kbd"
import { cn } from "@/lib/utils"

/**
 * Global search box. Submitting navigates to Explore with `?q=` (the "/" route owns
 * filtering, agent C). Press "/" anywhere to focus.
 */
export function HeaderSearch({
  className,
  placeholder = "Search characters",
}: {
  className?: string
  placeholder?: string
}) {
  const navigate = useNavigate()
  const [q, setQ] = useState("")
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement | null
      if (
        e.key === "/" &&
        !(
          t &&
          (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName))
        )
      ) {
        e.preventDefault()
        ref.current?.focus()
      }
    }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [])

  return (
    <form
      role="search"
      className={cn("w-full", className)}
      onSubmit={(e) => {
        e.preventDefault()
        void navigate({ to: "/", search: q.trim() ? { q: q.trim() } : {} })
      }}
    >
      <InputGroup className="h-8 bg-muted/60 shadow-none">
        <InputGroupAddon>
          <SearchIcon />
        </InputGroupAddon>
        <InputGroupInput
          ref={ref}
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder={placeholder}
          aria-label="Search"
        />
        <InputGroupAddon align="inline-end" className="hidden sm:flex">
          <Kbd>/</Kbd>
        </InputGroupAddon>
      </InputGroup>
    </form>
  )
}
