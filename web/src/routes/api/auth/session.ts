// Owner: foundation. GET -> { user: SessionUser | null }. (The app itself uses getSessionFn.)
import { createFileRoute } from "@tanstack/react-router"
import { getSessionUser } from "@/server/auth"
import { withErrors } from "@/server/http"

export const Route = createFileRoute("/api/auth/session")({
  server: {
    handlers: {
      GET: () =>
        withErrors(async () => {
          const user = await getSessionUser()
          return Response.json(
            { user },
            { headers: { "Cache-Control": "no-store" } }
          )
        }),
    },
  },
})
