import { Link } from "@tanstack/react-router"
import { appChain, CHAIN_ENV } from "@/lib/chain"
import { Logo } from "./logo"
import { NAV_ITEMS } from "./nav"

export function AppFooter() {
  return (
    <footer className="mt-auto border-t">
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 text-sm sm:px-6 md:flex-row md:items-center md:justify-between">
        <div className="flex items-center gap-3">
          <Logo />
          <span className="text-muted-foreground">
            Character IP as an RWA on BNB Chain
          </span>
        </div>
        <nav className="flex flex-wrap gap-x-5 gap-y-2">
          {NAV_ITEMS.map((item) => (
            <Link
              key={item.to}
              to={item.to}
              className="text-muted-foreground hover:text-foreground"
            >
              {item.label}
            </Link>
          ))}
        </nav>
      </div>
      <div className="mx-auto flex w-full max-w-6xl flex-col gap-1 px-4 pb-8 font-mono text-xs text-muted-foreground sm:flex-row sm:justify-between sm:px-6">
        <span>
          Flap Pool Launch · {appChain.name} · chain {appChain.id}
        </span>
        <span>
          {CHAIN_ENV === "local" ? "anvil fork" : "testnet"} · test assets only
        </span>
      </div>
    </footer>
  )
}
