// Owner: foundation. POST { message, signature } -> sets httpOnly session cookie, returns { user }.
import { createFileRoute } from "@tanstack/react-router"
import { z } from "zod"
import { httpError, signInWithSiwe } from "@/server/auth"
import { withErrors } from "@/server/http"

const body = z.object({
  message: z.string().min(1).max(4000),
  signature: z.string().regex(/^0x[0-9a-fA-F]+$/),
})

export const Route = createFileRoute("/api/auth/verify")({
  server: {
    handlers: {
      POST: ({ request }) =>
        withErrors(async () => {
          const parsed = body.safeParse(await request.json().catch(() => null))
          if (!parsed.success)
            throw httpError(400, "Expected { message, signature }")
          const user = await signInWithSiwe({
            message: parsed.data.message,
            signature: parsed.data.signature as `0x${string}`,
          })
          return Response.json({ user })
        }),
    },
  },
})
