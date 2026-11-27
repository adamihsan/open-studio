import { useState } from "react"
import { Link } from "@tanstack/react-router"
import { MenuIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Badge } from "@/components/ui/badge"
import {
  Sheet,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet"
import { ThemeToggle } from "@/components/theme/theme-toggle"
import { WalletButton } from "@/components/wallet/wallet-button"
import { CHAIN_ENV } from "@/lib/chain"
import { useSession } from "@/lib/session"
import { HeaderSearch } from "./header-search"
import { Logo } from "./logo"
import { NAV_ITEMS } from "./nav"

const linkClass =
  "rounded-md px-2.5 py-1.5 text-sm text-muted-foreground transition-colors hover:bg-muted hover:text-foreground data-[status=active]:text-foreground"

export function AppHeader() {
  const { user } = useSession()
  const [open, setOpen] = useState(false)
  const items = [
    ...NAV_ITEMS,
    ...(user?.isAdmin
      ? [{ to: "/admin" as const, label: "Admin", exact: false }]
      : []),
  ]

  return (
    <header className="sticky top-0 z-40 w-full border-b bg-background/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 w-full max-w-6xl items-center gap-2 px-4 sm:gap-3 sm:px-6">
        <Sheet open={open} onOpenChange={setOpen}>
          <SheetTrigger asChild>
            <Button
              variant="ghost"
              size="icon-sm"
              className="lg:hidden"
              aria-label="Open menu"
            >
              <MenuIcon />
            </Button>
          </SheetTrigger>
          <SheetContent side="left" className="w-72">
            <SheetHeader>
              <SheetTitle>
                <Logo />
              </SheetTitle>
            </SheetHeader>
            <div className="px-4">
              <HeaderSearch />
            </div>
            <nav className="flex flex-col gap-0.5 px-2">
              {items.map((item) => (
                <Link
                  key={item.to}
                  to={item.to}
                  activeOptions={{ exact: item.exact }}
                  onClick={() => setOpen(false)}
                  className={linkClass}
                >
                  {item.label}
                </Link>
              ))}
            </nav>
            <div className="mt-auto flex items-center justify-between border-t px-4 py-3 text-sm text-muted-foreground">
              Theme
              <ThemeToggle />
            </div>
          </SheetContent>
        </Sheet>

        <Link
          to="/"
          className="flex shrink-0 items-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring"
        >
          <Logo />
        </Link>

        <HeaderSearch className="hidden max-w-64 min-w-40 flex-1 md:block lg:hidden xl:block" />

        <nav className="hidden items-center lg:flex">
          {items.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              activeOptions={{ exact: item.exact }}
              className={linkClass}
            >
              {item.label}
            </Link>
          ))}
        </nav>

        <div className="ml-auto flex items-center gap-1.5">
          {CHAIN_ENV === "local" ? (
            <Badge variant="muted" className="hidden font-mono lg:inline-flex">
              local
            </Badge>
          ) : null}
          <div className="hidden sm:block">
            <ThemeToggle />
          </div>
          <WalletButton />
        </div>
      </div>
    </header>
  )
}
