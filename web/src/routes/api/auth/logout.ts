// Owner: foundation. POST -> deletes the session and clears the cookie.
import { createFileRoute } from "@tanstack/react-router"
import { signOut } from "@/server/auth"
import { withErrors } from "@/server/http"

export const Route = createFileRoute("/api/auth/logout")({
  server: {
    handlers: {
      POST: () =>
        withErrors(async () => {
          await signOut()
          return Response.json({ ok: true })
        }),
    },
  },
})
