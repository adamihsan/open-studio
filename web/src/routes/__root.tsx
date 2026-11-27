// Owner: foundation. App shell: providers, header, footer, 404 + error boundaries.
import {
  HeadContent,
  Link,
  Scripts,
  createRootRouteWithContext,
} from "@tanstack/react-router"
import { TanStackRouterDevtoolsPanel } from "@tanstack/react-router-devtools"
import { TanStackDevtools } from "@tanstack/react-devtools"
import { CompassIcon, TriangleAlertIcon } from "lucide-react"
import { Providers } from "@/components/providers"
import { AppHeader } from "@/components/layout/app-header"
import { AppFooter } from "@/components/layout/app-footer"
import { PageContainer } from "@/components/shared/page-container"
import { EmptyState } from "@/components/shared/empty-state"
import { Button } from "@/components/ui/button"
import { themeInitScript } from "@/components/theme/theme-provider"
import { sessionQueryOptions } from "@/lib/session"
import { buildSeoHead, siteOriginQuery } from "@/lib/seo"
import type { RouterContext } from "@/router"

import appCss from "../styles.css?url"

export const Route = createRootRouteWithContext<RouterContext>()({
  // Resolve the session before rendering (server and client) so session-dependent UI
  // ("your mission", balances, sign-in prompts) is identical in the SSR HTML and the
  // first client render. Cached by React Query (staleTime 60s), so navigations are free.
  beforeLoad: async ({ context }) => {
    await context.queryClient
      .ensureQueryData(sessionQueryOptions)
      .catch(() => null)
  },
  // Site origin for absolute URLs in the head (canonical, og:*, twitter:*); cached forever.
  loader: ({ context }) => context.queryClient.ensureQueryData(siteOriginQuery),
  head: ({ matches }) => {
    const seo = buildSeoHead(matches)
    return {
      meta: [
        { charSet: "utf-8" },
        {
          name: "viewport",
          content: "width=device-width, initial-scale=1, viewport-fit=cover",
        },
        ...seo.meta,
        { name: "theme-color", content: "#fcfcfd" },
      ],
      links: [
        ...seo.links,
        { rel: "stylesheet", href: appCss },
        { rel: "icon", href: "/favicon.ico?v=2", sizes: "16x16 32x32" },
        {
          rel: "icon",
          href: "/favicon-32.png?v=2",
          type: "image/png",
          sizes: "32x32",
        },
        {
          rel: "icon",
          href: "/favicon-16.png?v=2",
          type: "image/png",
          sizes: "16x16",
        },
        { rel: "apple-touch-icon", href: "/apple-touch-icon.png?v=2" },
        { rel: "manifest", href: "/manifest.json" },
      ],
    }
  },
  notFoundComponent: () => (
    <PageContainer size="narrow">
      <EmptyState
        icon={CompassIcon}
        title="Page not found"
        description="That page does not exist, or the character has not been launched yet."
        action={
          <Button asChild>
            <Link to="/">Back to Explore</Link>
          </Button>
        }
      />
    </PageContainer>
  ),
  errorComponent: ({ error }) => (
    <PageContainer size="narrow">
      <EmptyState
        icon={TriangleAlertIcon}
        title="Something went wrong"
        description={error instanceof Error ? error.message : String(error)}
        action={
          <Button variant="outline" onClick={() => window.location.reload()}>
            Reload
          </Button>
        }
      />
    </PageContainer>
  ),
  shellComponent: RootDocument,
})

function RootDocument({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeInitScript }} />
        <HeadContent />
      </head>
      <body>
        <Providers>
          <div className="relative flex min-h-svh flex-col">
            <AppHeader />
            <main className="flex flex-1 flex-col">{children}</main>
            <AppFooter />
          </div>
        </Providers>
        {import.meta.env.DEV ? (
          <TanStackDevtools
            config={{ position: "bottom-left" }}
            plugins={[
              {
                name: "Tanstack Router",
                render: <TanStackRouterDevtoolsPanel />,
              },
            ]}
          />
        ) : null}
        <Scripts />
      </body>
    </html>
  )
}
