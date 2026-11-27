/**
 * SIWE sign-in / sign-out for the connected wallet.
 *   const { signIn, signOut, isSigningIn } = useSignIn()
 */
import { useCallback, useState } from "react"
import { useQueryClient } from "@tanstack/react-query"
import { useAccount, useDisconnect, useSignMessage } from "wagmi"
import { createSiweMessage } from "viem/siwe"
import type { Address } from "viem"
import { toast } from "sonner"
import { APP_CHAIN_ID } from "@/lib/chain"
import { invalidateSession, SESSION_QUERY_KEY } from "@/lib/session"
import { decodeTxError } from "@/lib/tx-errors"

async function postJson<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    headers:
      body === undefined ? undefined : { "Content-Type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  })
  const json = (await res.json().catch(() => ({}))) as T & { error?: string }
  if (!res.ok) throw new Error(json.error ?? `Request failed (${res.status})`)
  return json
}

export function useSignIn() {
  const { address } = useAccount()
  const { signMessageAsync } = useSignMessage()
  const { disconnectAsync } = useDisconnect()
  const queryClient = useQueryClient()
  const [isSigningIn, setSigningIn] = useState(false)

  /** Pass the address right after connectAsync (before useAccount re-renders). */
  const signIn = useCallback(
    async (addressOverride?: Address) => {
      const account = addressOverride ?? address
      if (!account) {
        toast.error("Connect a wallet first")
        return false
      }
      setSigningIn(true)
      try {
        const { nonce } = await postJson<{ nonce: string }>("/api/auth/nonce")
        const message = createSiweMessage({
          domain: window.location.host,
          address: account,
          statement: "Sign in to Open Studio Protocol.",
          uri: window.location.origin,
          version: "1",
          chainId: APP_CHAIN_ID,
          nonce,
          issuedAt: new Date(),
          expirationTime: new Date(Date.now() + 10 * 60 * 1000),
        })
        // No explicit `account`: the connector client signs (local key for the dev wallet).
        const signature = await signMessageAsync({ message })
        await postJson("/api/auth/verify", { message, signature })
        await invalidateSession(queryClient)
        toast.success("Signed in")
        return true
      } catch (err) {
        const d = decodeTxError(err)
        if (!d.userRejected) toast.error(d.message)
        return false
      } finally {
        setSigningIn(false)
      }
    },
    [address, signMessageAsync, queryClient]
  )

  const signOut = useCallback(
    async ({ disconnect = true }: { disconnect?: boolean } = {}) => {
      await postJson("/api/auth/logout", {}).catch(() => {})
      queryClient.setQueryData(SESSION_QUERY_KEY, null)
      await invalidateSession(queryClient)
      if (disconnect) await disconnectAsync().catch(() => {})
    },
    [queryClient, disconnectAsync]
  )

  return { signIn, signOut, isSigningIn }
}
