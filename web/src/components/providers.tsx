import { WagmiProvider } from "wagmi"
import { TooltipProvider } from "@/components/ui/tooltip"
import { Toaster } from "@/components/ui/sonner"
import { ThemeProvider } from "@/components/theme/theme-provider"
import { wagmiConfig } from "@/lib/wagmi"

/** App-wide client providers. QueryClientProvider is added by the router SSR-query integration. */
export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider>
      <WagmiProvider config={wagmiConfig} reconnectOnMount>
        <TooltipProvider delayDuration={200}>
          {children}
          <Toaster position="bottom-right" richColors={false} closeButton />
        </TooltipProvider>
      </WagmiProvider>
    </ThemeProvider>
  )
}
