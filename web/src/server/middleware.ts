/**
 * Server-function middleware. Safe to import from client-reachable files: the Start
 * compiler strips `.server()` bodies (and their server-only imports) from client bundles.
 *
 *   export const myFn = createServerFn({ method: "POST" })
 *     .middleware([authMiddleware])
 *     .validator(z.object({ ... }))
 *     .handler(async ({ data, context }) => { context.user.address ... })
 */
import { createMiddleware } from "@tanstack/react-start"
import { requireAdmin, requireUser } from "./auth"

export const authMiddleware = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const user = await requireUser()
    return next({ context: { user } })
  }
)

export const adminMiddleware = createMiddleware({ type: "function" }).server(
  async ({ next }) => {
    const user = await requireAdmin()
    return next({ context: { user } })
  }
)
