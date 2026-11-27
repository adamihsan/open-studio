/**
 * Client-side session access.
 *   const { user, isLoading } = useSession()      // user: SessionUser | null
 *   context.queryClient.ensureQueryData(sessionQueryOptions)   // in loaders
 *   invalidateSession(queryClient)                 // after sign-in / sign-out
 */
import { queryOptions, useQuery, type QueryClient } from "@tanstack/react-query"
import { createServerFn } from "@tanstack/react-start"
import type { Address } from "viem"
import { getSessionUser } from "@/server/auth"

export interface SessionUser {
  address: Address
  xHandle: string | null
  isAdmin: boolean
}

export const getSessionFn = createServerFn({ method: "GET" }).handler(
  async (): Promise<SessionUser | null> => getSessionUser()
)

export const SESSION_QUERY_KEY = ["session"] as const

export const sessionQueryOptions = queryOptions({
  queryKey: SESSION_QUERY_KEY,
  queryFn: () => getSessionFn(),
  staleTime: 60_000,
})

export function useSession() {
  const q = useQuery(sessionQueryOptions)
  return {
    user: q.data ?? null,
    isLoading: q.isPending,
    isSignedIn: !!q.data,
    refetch: q.refetch,
  }
}

export function invalidateSession(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: SESSION_QUERY_KEY })
}
