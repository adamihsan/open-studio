// Owner: agent E. Wallet <-> X account linking, behind two methods:
//   (a) TweetLinker: we issue a one-time code, the user posts it, we read the tweet through the XReader and
//       take the author id / handle from the API response.
//   (b) OAuthLinker: "Sign in with X", OAuth 2.0 Authorization Code + PKCE (confidential client), enabled
//       only when X_CLIENT_ID and X_CLIENT_SECRET are set. Callback: /api/x/callback.
// Both end in linkXAccount(), which enforces uniqueness both ways.
import "@tanstack/react-start/server-only"
import { createHash, randomBytes } from "node:crypto"
import { and, eq, inArray, lt, or } from "drizzle-orm"
import type { Address } from "viem"
import { db, schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import { httpError } from "@/server/auth"
import { serverEnv } from "@/server/env"
import { parseTweetUrl } from "./lib"
import { getXReader, XApiError } from "./x-provider.server"

const CHALLENGE_TTL_MS = 30 * 60_000
const OAUTH_TTL_MS = 10 * 60_000

export function xOauthConfig(): { clientId: string; clientSecret: string } | null {
  const { X_CLIENT_ID: clientId, X_CLIENT_SECRET: clientSecret } = serverEnv()
  return clientId && clientSecret ? { clientId, clientSecret } : null
}

export async function getLinkedX(address: Address) {
  const [row] = await db
    .select()
    .from(schema.xAccounts)
    .where(eq(schema.xAccounts.address, normAddress(address)))
  return row ?? null
}

export async function linkXAccount(input: {
  address: Address
  xId: string
  xHandle: string
  method: "tweet" | "oauth"
  source: string
  verifyTweetId?: string
}) {
  const address = normAddress(input.address)
  const xHandle = input.xHandle.toLowerCase()
  return db.transaction(async (tx) => {
    const [byX] = await tx
      .select()
      .from(schema.xAccounts)
      .where(eq(schema.xAccounts.xId, input.xId))
    if (byX && byX.address !== address)
      throw httpError(409, `@${byX.xHandle} is already linked to another wallet`)
    const [mine] = await tx
      .select()
      .from(schema.xAccounts)
      .where(eq(schema.xAccounts.address, address))
    if (mine && mine.xId !== input.xId)
      throw httpError(409, `This wallet is already linked to @${mine.xHandle}; unlink it first`)
    await tx
      .insert(schema.xAccounts)
      .values({
        address,
        xId: input.xId,
        xHandle,
        method: input.method,
        source: input.source,
        verifyTweetId: input.verifyTweetId,
      })
      .onConflictDoUpdate({
        target: schema.xAccounts.address,
        set: { xHandle, method: input.method, source: input.source, linkedAt: new Date() },
      })
    await tx
      .update(schema.users)
      .set({ xHandle })
      .where(eq(schema.users.address, address))
    await tx.delete(schema.xLinkChallenges).where(eq(schema.xLinkChallenges.address, address))
    return { xId: input.xId, xHandle }
  })
}

/**
 * Missions that block unlinking: the wallet or its X account has an entry in a mission that is still open
 * on-chain (running, or past its deadline and awaiting settlement). Settlement pays by wallet, but the X
 * account is what the entry's metrics are read from, so the link stays until the mission closes.
 */
export async function unlinkBlockers(address: Address, xId?: string) {
  const a = normAddress(address)
  return db
    .select({
      vault: schema.missions.vault,
      missionId: schema.missions.missionId,
      title: schema.missions.title,
      deadline: schema.missions.deadline,
    })
    .from(schema.missionEntries)
    .innerJoin(
      schema.missions,
      and(
        eq(schema.missions.vault, schema.missionEntries.vault),
        eq(schema.missions.missionId, schema.missionEntries.missionId)
      )
    )
    .where(
      and(
        eq(schema.missions.status, "open"),
        xId
          ? or(eq(schema.missionEntries.account, a), eq(schema.missionEntries.xId, xId))
          : eq(schema.missionEntries.account, a)
      )
    )
    .limit(20)
}

/** Unlinking is blocked while the wallet or X account has an entry in a mission that is not closed. */
export async function unlinkXAccount(address: Address) {
  const linked = await getLinkedX(address)
  if (!linked) return
  const busy = await unlinkBlockers(linked.address, linked.xId)
  if (busy.length) {
    const names = busy.map((b) => b.title || `Mission #${b.missionId}`).slice(0, 3).join(", ")
    throw httpError(
      409,
      `@${linked.xHandle} has entries in ${busy.length} mission${busy.length > 1 ? "s" : ""} that ${busy.length > 1 ? "are" : "is"} not settled yet (${names}). Unlink after ${busy.length > 1 ? "they close" : "it closes"}.`
    )
  }
  await db.delete(schema.xAccounts).where(eq(schema.xAccounts.address, linked.address))
  await db
    .update(schema.users)
    .set({ xHandle: null })
    .where(eq(schema.users.address, linked.address))
}

// ── (a) verification tweet ───────────────────────────────────────────────────────────────

export const tweetLinker = {
  /** Returns the current (or a fresh) one-time code. */
  async start(address: Address) {
    const a = normAddress(address)
    const [existing] = await db
      .select()
      .from(schema.xLinkChallenges)
      .where(eq(schema.xLinkChallenges.address, a))
    if (existing && existing.expiresAt.getTime() > Date.now() + 5 * 60_000) {
      return { code: existing.code, expiresAt: existing.expiresAt }
    }
    const code = `osp-x-${randomBytes(4).toString("hex")}`
    const expiresAt = new Date(Date.now() + CHALLENGE_TTL_MS)
    await db
      .insert(schema.xLinkChallenges)
      .values({ address: a, code, expiresAt })
      .onConflictDoUpdate({
        target: schema.xLinkChallenges.address,
        set: { code, expiresAt, createdAt: new Date() },
      })
    await db.delete(schema.xLinkChallenges).where(lt(schema.xLinkChallenges.expiresAt, new Date()))
    return { code, expiresAt }
  },

  async verify(address: Address, url: string) {
    const parsed = parseTweetUrl(url)
    if (!parsed) throw httpError(400, "Paste a link like https://x.com/you/status/123…")
    const [ch] = await db
      .select()
      .from(schema.xLinkChallenges)
      .where(eq(schema.xLinkChallenges.address, normAddress(address)))
    if (!ch || ch.expiresAt.getTime() < Date.now())
      throw httpError(400, "Your verification code expired; get a new one")
    const reader = getXReader()
    if (!reader) throw httpError(503, "X API is not configured on this server (X_BEARER_TOKEN)")
    let tweet
    try {
      const res = await reader.getTweets([
        { id: parsed.tweetId, handle: parsed.handle, stubText: `Verifying for Open Studio: ${ch.code}` },
      ])
      tweet = res.get(parsed.tweetId)
    } catch (err) {
      throw httpError(502, err instanceof XApiError ? err.message : "Could not read the tweet from X")
    }
    if (!tweet) throw httpError(404, "Tweet not found (deleted, protected, or wrong link)")
    if (!tweet.text.toLowerCase().includes(ch.code.toLowerCase()))
      throw httpError(400, `That tweet does not contain your code ${ch.code}`)
    if (!tweet.authorId) throw httpError(502, "X did not return the tweet's author")
    return linkXAccount({
      address,
      xId: tweet.authorId,
      xHandle: tweet.authorHandle || parsed.handle,
      method: "tweet",
      source: reader.kind,
      verifyTweetId: tweet.id,
    })
  },
}

// ── (b) Sign in with X (OAuth 2.0 PKCE) ──────────────────────────────────────────────────

const b64url = (buf: Buffer) => buf.toString("base64url")

export const oauthLinker = {
  available: () => xOauthConfig() !== null,

  async start(address: Address, origin: string, returnTo?: string) {
    const cfg = xOauthConfig()
    if (!cfg) throw httpError(503, "Sign in with X is not configured (X_CLIENT_ID / X_CLIENT_SECRET)")
    const state = b64url(randomBytes(24))
    const codeVerifier = b64url(randomBytes(48))
    const challenge = b64url(createHash("sha256").update(codeVerifier).digest())
    const redirectUri = `${origin.replace(/\/$/, "")}/api/x/callback`
    await db.delete(schema.xOauthStates).where(lt(schema.xOauthStates.expiresAt, new Date()))
    await db.insert(schema.xOauthStates).values({
      state,
      address: normAddress(address),
      codeVerifier,
      redirectUri,
      returnTo: returnTo && returnTo.startsWith("/") && !returnTo.startsWith("//") ? returnTo : null,
      expiresAt: new Date(Date.now() + OAUTH_TTL_MS),
    })
    const u = new URL("https://x.com/i/oauth2/authorize")
    u.searchParams.set("response_type", "code")
    u.searchParams.set("client_id", cfg.clientId)
    u.searchParams.set("redirect_uri", redirectUri)
    u.searchParams.set("scope", "tweet.read users.read")
    u.searchParams.set("state", state)
    u.searchParams.set("code_challenge", challenge)
    u.searchParams.set("code_challenge_method", "S256")
    return u.toString()
  },

  /** Handles the redirect. `sessionAddress` must match the wallet that started the flow. */
  async callback(params: { state: string; code: string; sessionAddress: Address | null }) {
    const cfg = xOauthConfig()
    if (!cfg) throw httpError(503, "Sign in with X is not configured")
    const [row] = await db
      .delete(schema.xOauthStates)
      .where(eq(schema.xOauthStates.state, params.state))
      .returning()
    if (!row || row.expiresAt.getTime() < Date.now()) throw httpError(400, "Sign-in expired; try again")
    if (!params.sessionAddress || normAddress(params.sessionAddress) !== row.address)
      throw httpError(401, "Sign in with the same wallet that started linking")
    const tokenRes = await fetch("https://api.x.com/2/oauth2/token", {
      method: "POST",
      headers: {
        "content-type": "application/x-www-form-urlencoded",
        authorization: `Basic ${Buffer.from(`${cfg.clientId}:${cfg.clientSecret}`).toString("base64")}`,
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code: params.code,
        redirect_uri: row.redirectUri,
        code_verifier: row.codeVerifier,
        client_id: cfg.clientId,
      }),
      signal: AbortSignal.timeout(15_000),
    })
    if (!tokenRes.ok) throw httpError(502, `X token exchange failed (${tokenRes.status})`)
    const token = (await tokenRes.json()) as { access_token?: string }
    if (!token.access_token) throw httpError(502, "X did not return an access token")
    const meRes = await fetch("https://api.x.com/2/users/me", {
      headers: { authorization: `Bearer ${token.access_token}` },
      signal: AbortSignal.timeout(15_000),
    })
    if (!meRes.ok) throw httpError(502, `X /users/me failed (${meRes.status})`)
    const me = (await meRes.json()) as { data?: { id: string; username: string } }
    if (!me.data?.id) throw httpError(502, "X did not return the account")
    await linkXAccount({
      address: row.address,
      xId: me.data.id,
      xHandle: me.data.username,
      method: "oauth",
      source: "x_api",
    })
    return { returnTo: row.returnTo ?? "/missions" }
  },
}

/** Linked X accounts for a set of wallets (leaderboard "verified" marks). */
export async function linkedXFor(addresses: ReadonlyArray<string>) {
  if (!addresses.length) return new Map<string, string>()
  const rows = await db
    .select({ address: schema.xAccounts.address, xHandle: schema.xAccounts.xHandle })
    .from(schema.xAccounts)
    .where(inArray(schema.xAccounts.address, addresses.map(normAddress)))
  return new Map(rows.map((r) => [r.address, r.xHandle]))
}
