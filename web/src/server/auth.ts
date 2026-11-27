/**
 * Server-only auth helpers (SIWE + DB-backed sessions in an httpOnly cookie).
 *
 *   const user = await getSessionUser()   // SessionUser | null  (inside server fns / server routes)
 *   const user = await requireUser()      // throws 401 Response if signed out
 *   const admin = await requireAdmin()    // throws 401/403
 *   isAdmin(address)                      // from ADMIN_ADDRESSES
 *
 * For server functions you can also use `authMiddleware` / `adminMiddleware` from
 * `@/server/middleware`, which put `context.user` in the handler.
 */
import "@tanstack/react-start/server-only"
import { createHmac, randomBytes } from "node:crypto"
import { and, eq, gt, isNull, lt } from "drizzle-orm"
import { getAddress, verifyMessage, type Address, type Hex } from "viem"
import { parseSiweMessage, validateSiweMessage } from "viem/siwe"
import {
  deleteCookie,
  getCookie,
  getRequest,
  setCookie,
} from "@tanstack/react-start/server"
import { db, schema } from "@/db/client"
import { APP_CHAIN_ID } from "@/lib/chain"
import { serverEnv } from "./env"
import { getPublicClient } from "./chain"

export const SESSION_COOKIE = "osp_session"
const SESSION_TTL_MS = 30 * 24 * 60 * 60 * 1000 // 30 days
const NONCE_TTL_MS = 10 * 60 * 1000 // 10 minutes

export interface SessionUser {
  /** Checksummed address. */
  address: Address
  xHandle: string | null
  isAdmin: boolean
}

export function isAdmin(address: string | null | undefined): boolean {
  if (!address) return false
  return serverEnv().ADMIN_ADDRESSES.includes(address.toLowerCase())
}

function hashToken(token: string): string {
  return createHmac("sha256", serverEnv().SESSION_SECRET)
    .update(token)
    .digest("hex")
}

/**
 * Error with an HTTP status. In server fns it reaches the client as an Error with this
 * message; in server routes wrap the handler with `handleRoute` (see `@/server/http`).
 */
export class HttpError extends Error {
  constructor(
    public status: number,
    message: string
  ) {
    super(message)
    this.name = "HttpError"
  }
}

export function httpError(status: number, message: string): HttpError {
  return new HttpError(status, message)
}

// ---------------------------------------------------------------- nonces

export async function createNonce(): Promise<string> {
  // SIWE nonces must be alphanumeric, >= 8 chars.
  const nonce = randomBytes(16).toString("hex")
  const now = Date.now()
  await db.insert(schema.siweNonces).values({
    nonce,
    expiresAt: new Date(now + NONCE_TTL_MS),
  })
  // Opportunistic cleanup of stale nonces.
  await db
    .delete(schema.siweNonces)
    .where(lt(schema.siweNonces.expiresAt, new Date(now - NONCE_TTL_MS)))
  return nonce
}

/** Atomically marks a nonce used. Returns false if unknown, expired or already used. */
async function consumeNonce(nonce: string): Promise<boolean> {
  const rows = await db
    .update(schema.siweNonces)
    .set({ usedAt: new Date() })
    .where(
      and(
        eq(schema.siweNonces.nonce, nonce),
        isNull(schema.siweNonces.usedAt),
        gt(schema.siweNonces.expiresAt, new Date())
      )
    )
    .returning({ nonce: schema.siweNonces.nonce })
  return rows.length === 1
}

// ---------------------------------------------------------------- verify + session

export interface VerifySiweInput {
  message: string
  signature: Hex
}

/**
 * Verifies a SIWE message against the current request's host, consumes the nonce,
 * upserts the user and sets the session cookie. Returns the session user or throws.
 */
export async function signInWithSiwe({
  message,
  signature,
}: VerifySiweInput): Promise<SessionUser> {
  const request = getRequest()
  const host =
    request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? ""
  const parsed = parseSiweMessage(message)
  if (!parsed.address || !parsed.nonce)
    throw httpError(400, "Malformed SIWE message")

  const valid = validateSiweMessage({
    message: parsed,
    domain: host,
    time: new Date(),
  })
  if (!valid)
    throw httpError(400, "SIWE message invalid for this domain or expired")
  if (parsed.chainId !== APP_CHAIN_ID)
    throw httpError(400, `Wrong chain (expected ${APP_CHAIN_ID})`)

  // EOAs verify offline; fall back to RPC (ERC-1271 / ERC-6492 smart accounts).
  let ok = await verifyMessage({
    address: parsed.address,
    message,
    signature,
  }).catch(() => false)
  if (!ok) {
    ok = await getPublicClient()
      .verifyMessage({ address: parsed.address, message, signature })
      .catch(() => false)
  }
  if (!ok) throw httpError(401, "Invalid signature")
  if (!(await consumeNonce(parsed.nonce)))
    throw httpError(401, "Nonce expired or already used")

  const address = getAddress(parsed.address)
  await db
    .insert(schema.users)
    .values({ address })
    .onConflictDoUpdate({
      target: schema.users.address,
      set: { lastSeenAt: new Date() },
    })

  const token = randomBytes(32).toString("base64url")
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS)
  await db.insert(schema.sessions).values({
    id: hashToken(token),
    address,
    chainId: String(parsed.chainId),
    userAgent: request.headers.get("user-agent")?.slice(0, 255) ?? null,
    expiresAt,
  })

  setCookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: serverEnv().isProd,
    path: "/",
    expires: expiresAt,
  })

  const [user] = await db
    .select()
    .from(schema.users)
    .where(eq(schema.users.address, address))
  return { address, xHandle: user?.xHandle ?? null, isAdmin: isAdmin(address) }
}

/** Current user from the session cookie, or null. Works in server fns and server routes. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const token = getCookie(SESSION_COOKIE)
  if (!token) return null
  const rows = await db
    .select({ address: schema.users.address, xHandle: schema.users.xHandle })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.address, schema.sessions.address))
    .where(
      and(
        eq(schema.sessions.id, hashToken(token)),
        gt(schema.sessions.expiresAt, new Date())
      )
    )
    .limit(1)
  const row = rows[0]
  if (!row) return null
  const address = getAddress(row.address)
  return { address, xHandle: row.xHandle, isAdmin: isAdmin(address) }
}

/** Signed-in user or throw 401. Call at the top of protected server-fn handlers. */
export async function requireUser(): Promise<SessionUser> {
  const user = await getSessionUser()
  if (!user) throw httpError(401, "Sign in required")
  return user
}

/** Admin user or throw 401/403. */
export async function requireAdmin(): Promise<SessionUser> {
  const user = await requireUser()
  if (!user.isAdmin) throw httpError(403, "Admins only")
  return user
}

export async function signOut(): Promise<void> {
  const token = getCookie(SESSION_COOKIE)
  if (token) {
    await db
      .delete(schema.sessions)
      .where(eq(schema.sessions.id, hashToken(token)))
  }
  deleteCookie(SESSION_COOKIE, { path: "/" })
}
