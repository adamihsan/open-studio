/** Helpers for server routes (`server.handlers`). */
import "@tanstack/react-start/server-only"
import { HttpError } from "./auth"

/**
 * Runs a server-route body, mapping HttpError -> JSON `{ error }` with its status and any
 * other error -> 500.
 *
 *   GET: ({ request }) => withErrors(async () => Response.json(await thing(request)))
 */
export async function withErrors(
  fn: () => Promise<Response>
): Promise<Response> {
  try {
    return await fn()
  } catch (err) {
    if (err instanceof HttpError) {
      return Response.json({ error: err.message }, { status: err.status })
    }
    if (err instanceof Response) return err
    console.error("[route] unhandled error", err)
    return Response.json({ error: "Internal error" }, { status: 500 })
  }
}
