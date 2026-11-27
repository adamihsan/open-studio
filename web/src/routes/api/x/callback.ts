// Owner: agent E. "Sign in with X" (OAuth 2.0 PKCE) redirect target: links the X account to the signed-in
// wallet, then redirects back (to returnTo, default /missions) with ?x=linked or ?x=error&reason=….
import { createFileRoute } from "@tanstack/react-router"
import { getSessionUser, HttpError } from "@/server/auth"
import { oauthLinker } from "@/features/missions/x-link.server"

function back(path: string, params: Record<string, string>) {
  const u = new URL(path, "http://local")
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, v)
  return new Response(null, { status: 302, headers: { location: `${u.pathname}${u.search}` } })
}

export const Route = createFileRoute("/api/x/callback")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const url = new URL(request.url)
        const state = url.searchParams.get("state")
        const code = url.searchParams.get("code")
        const denied = url.searchParams.get("error")
        if (denied) return back("/missions", { x: "error", reason: "X sign-in was cancelled" })
        if (!state || !code) return back("/missions", { x: "error", reason: "Missing code or state from X" })
        try {
          const user = await getSessionUser()
          const { returnTo } = await oauthLinker.callback({ state, code, sessionAddress: user?.address ?? null })
          return back(returnTo, { x: "linked" })
        } catch (err) {
          const reason = err instanceof HttpError ? err.message : "Linking failed"
          if (!(err instanceof HttpError)) console.error("[x/callback]", err)
          return back("/missions", { x: "error", reason })
        }
      },
    },
  },
})
