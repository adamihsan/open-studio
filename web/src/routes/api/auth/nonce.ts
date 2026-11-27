// Owner: foundation. GET -> { nonce } for a SIWE message (single use, 10 min TTL).
import { createFileRoute } from "@tanstack/react-router"
import { createNonce } from "@/server/auth"
import { withErrors } from "@/server/http"

export const Route = createFileRoute("/api/auth/nonce")({
  server: {
    handlers: {
      GET: () =>
        withErrors(async () => {
          const nonce = await createNonce()
          return Response.json(
            { nonce },
            { headers: { "Cache-Control": "no-store" } }
          )
        }),
    },
  },
})
