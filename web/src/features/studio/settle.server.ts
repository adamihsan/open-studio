/**
 * Studio settlement (server-only): reimburses the platform attester for inference with
 * MissionVault.drawStudio(amount, ref), one batch per character.
 *
 *   1. record:  in one locked DB tx, sum the character's succeeded + unbatched spend, insert a
 *               studio_draws row (deterministic ref = keccak256("osp.studio.draw:<id>")) and
 *               assign the generations to it.
 *   2. sign:    simulate, sign with a fixed nonce, store hash + raw tx (status "sent") BEFORE
 *               broadcasting.
 *   3. send:    broadcast, wait for the receipt -> "confirmed" (+ generations.drawnAt).
 *   Retry:      look for StudioDrawn(ref) first; else the receipt; else rebroadcast the SAME raw
 *               tx. If that nonce was consumed by another tx, ours can never land: "failed" and
 *               the generations are released for the next batch. No path draws a batch twice.
 *
 * One settle run at a time (session advisory lock): the worker's schedule and the admin
 * "Settle now" action share it.
 */
import "@tanstack/react-start/server-only"
import { randomUUID } from "node:crypto"
import { and, eq, inArray, isNull, sql } from "drizzle-orm"
import {
  encodeFunctionData,
  getAbiItem,
  keccak256,
  toHex,
  type Address,
  type Hash,
  type Hex,
} from "viem"
import { missionVaultAbi } from "@/contracts"
import { db, getPool, schema } from "@/db/client"
import { normAddress } from "@/db/columns"
import type { StudioDraw } from "@/db/schema/studio"
import { decodeTxError } from "@/lib/tx-errors"
import { getPlatformWalletClient, getPublicClient } from "@/server/chain"
import { getCharacterChain, lockCharacter } from "./budget.server"
import { SETTLE_MIN_USD, usd } from "./config"

const { generations, studioDraws } = schema
const RESEND_AFTER_MS = 2 * 60_000
const STUDIO_DRAWN = getAbiItem({ abi: missionVaultAbi, name: "StudioDrawn" })

type Log = (...a: Array<unknown>) => void

export function drawRef(id: string): Hex {
  return keccak256(toHex(`osp.studio.draw:${id}`))
}

export interface SettleResult {
  skipped?: "busy"
  draws: Array<{
    launcher: string
    id: string
    amount: string
    status: StudioDraw["status"]
    txHash: string | null
    error: string | null
  }>
}

// ------------------------------------------------------------------ state transitions

async function confirmDraw(d: StudioDraw, hash: Hash, log: Log) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(studioDraws)
      .set({
        status: "confirmed",
        txHash: hash,
        confirmedAt: new Date(),
        error: null,
      })
      .where(
        and(
          eq(studioDraws.id, d.id),
          inArray(studioDraws.status, ["pending", "sent"])
        )
      )
      .returning({ id: studioDraws.id })
    if (!row) return
    await tx
      .update(generations)
      .set({ drawnAt: new Date() })
      .where(eq(generations.drawId, d.id))
  })
  log(`[studio] draw ${d.id} confirmed: ${d.amount} from ${d.vault} (${hash})`)
}

async function failDraw(d: StudioDraw, error: string, log: Log) {
  await db.transaction(async (tx) => {
    const [row] = await tx
      .update(studioDraws)
      .set({ status: "failed", error: error.slice(0, 500) })
      .where(
        and(
          eq(studioDraws.id, d.id),
          inArray(studioDraws.status, ["pending", "sent"])
        )
      )
      .returning({ id: studioDraws.id })
    if (!row) return
    // Release for re-batching (a new batch gets a new ref).
    await tx
      .update(generations)
      .set({ drawId: null })
      .where(and(eq(generations.drawId, d.id), isNull(generations.drawnAt)))
  })
  log(`[studio] draw ${d.id} failed: ${error}`)
}

async function findDrawnLog(d: StudioDraw): Promise<Hash | null> {
  const logs = await getPublicClient().getLogs({
    address: d.vault,
    event: STUDIO_DRAWN,
    args: { ref: d.ref as Hex },
    fromBlock: d.fromBlock,
    toBlock: "latest",
  })
  return logs[0]?.transactionHash ?? null
}

// ------------------------------------------------------------------ sign + send

async function signAndSend(d: StudioDraw, log: Log): Promise<StudioDraw> {
  const wallet = getPlatformWalletClient()
  const pub = getPublicClient()
  const args = [d.amount, d.ref as Hex] as const
  try {
    await pub.simulateContract({
      address: d.vault,
      abi: missionVaultAbi,
      functionName: "drawStudio",
      args,
      account: wallet.account,
    })
  } catch (err) {
    const e = decodeTxError(err)
    await failDraw(d, `simulate: ${e.message}`, log)
    return { ...d, status: "failed", error: e.message }
  }
  const nonce = await pub.getTransactionCount({
    address: wallet.account.address,
    blockTag: "pending",
  })
  const request = await wallet.prepareTransactionRequest({
    account: wallet.account,
    chain: wallet.chain,
    to: d.vault,
    data: encodeFunctionData({
      abi: missionVaultAbi,
      functionName: "drawStudio",
      args,
    }),
    nonce,
  })
  const raw = await wallet.signTransaction(request as never)
  const hash = keccak256(raw)
  const [sent] = await db
    .update(studioDraws)
    .set({
      status: "sent",
      txHash: hash,
      nonce,
      rawTx: raw,
      sentAt: new Date(),
    })
    .where(and(eq(studioDraws.id, d.id), eq(studioDraws.status, "pending")))
    .returning()
  if (!sent) return d
  log(`[studio] draw ${d.id}: sending ${hash} (nonce ${nonce})`)
  return broadcastAndWait(sent, log)
}

async function broadcastAndWait(d: StudioDraw, log: Log): Promise<StudioDraw> {
  const pub = getPublicClient()
  try {
    await pub.sendRawTransaction({ serializedTransaction: d.rawTx as Hex })
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err)
    if (/already known|known transaction/i.test(msg)) {
      // fine: it is in the mempool
    } else if (/nonce too low|nonce has already been used/i.test(msg)) {
      // Our nonce is consumed. If not by us, this tx can never land.
      const found = await findDrawnLog(d)
      if (found) {
        await confirmDraw(d, found, log)
        return { ...d, status: "confirmed", txHash: found }
      }
      const r = await pub
        .getTransactionReceipt({ hash: d.txHash! })
        .catch(() => null)
      if (!r) {
        await failDraw(d, "nonce consumed by another transaction", log)
        return { ...d, status: "failed" }
      }
    } else {
      log(
        `[studio] draw ${d.id}: broadcast error (will retry): ${msg.slice(0, 200)}`
      )
      return d
    }
  }
  try {
    const r = await pub.waitForTransactionReceipt({
      hash: d.txHash!,
      timeout: 60_000,
    })
    if (r.status === "success") {
      await confirmDraw(d, d.txHash!, log)
      return { ...d, status: "confirmed" }
    }
    await failDraw(d, `reverted in ${d.txHash}`, log)
    return { ...d, status: "failed" }
  } catch (err) {
    log(
      `[studio] draw ${d.id}: no receipt yet (${err instanceof Error ? err.message.slice(0, 120) : err})`
    )
    return d
  }
}

/** Brings an unfinished draw to a terminal state if possible (idempotent). */
async function resolveDraw(d: StudioDraw, log: Log): Promise<StudioDraw> {
  const found = await findDrawnLog(d)
  if (found) {
    await confirmDraw(d, found, log)
    return { ...d, status: "confirmed", txHash: found }
  }
  if (d.status === "pending") return signAndSend(d, log)
  // sent
  const pub = getPublicClient()
  const r = await pub
    .getTransactionReceipt({ hash: d.txHash! })
    .catch(() => null)
  if (r) {
    if (r.status === "success") {
      await confirmDraw(d, d.txHash!, log)
      return { ...d, status: "confirmed" }
    }
    await failDraw(d, `reverted in ${d.txHash}`, log)
    return { ...d, status: "failed" }
  }
  const inPool = await pub.getTransaction({ hash: d.txHash! }).catch(() => null)
  if (inPool) return d
  if (d.sentAt && Date.now() - d.sentAt.getTime() < RESEND_AFTER_MS) return d
  log(`[studio] draw ${d.id}: rebroadcasting the stored tx ${d.txHash}`)
  return broadcastAndWait(d, log)
}

// ------------------------------------------------------------------ batches

async function recordBatch(
  launcher: Address,
  minAmount: bigint,
  trigger: string
) {
  const c = await getCharacterChain(launcher)
  if (!c?.vault) return null
  const fromBlock = await getPublicClient().getBlockNumber()
  return db.transaction(async (tx) => {
    await lockCharacter(tx, launcher)
    const rows = await tx
      .select({ id: generations.id, cost: generations.cost })
      .from(generations)
      .where(
        and(
          eq(generations.launcher, normAddress(launcher)),
          eq(generations.status, "succeeded"),
          isNull(generations.drawId),
          isNull(generations.drawnAt)
        )
      )
    const amount = rows.reduce((a, r) => a + r.cost, 0n)
    if (amount === 0n || amount < minAmount) return null
    const id = randomUUID()
    const [d] = await tx
      .insert(studioDraws)
      .values({
        id,
        launcher: normAddress(launcher),
        vault: c.vault!,
        ref: drawRef(id),
        amount,
        generationCount: rows.length,
        fromBlock,
        trigger,
      })
      .returning()
    await tx
      .update(generations)
      .set({ drawId: id })
      .where(
        inArray(
          generations.id,
          rows.map((r) => r.id)
        )
      )
    return d
  })
}

const LOCK_KEY = "osp:studio:settle"

/**
 * Settles every character (or one) whose confirmed undrawn spend reaches `minAmount`
 * (default SETTLE_MIN_USD; the admin action passes 1 wei). Unfinished draws are resolved first.
 */
export async function settleStudio(opts: {
  launcher?: Address
  minAmount?: bigint
  trigger?: "schedule" | "admin"
  log?: Log
}): Promise<SettleResult> {
  const log = opts.log ?? ((...a) => console.log(...a))
  const client = await getPool().connect()
  const out: SettleResult = { draws: [] }
  const push = (d: StudioDraw) =>
    out.draws.push({
      launcher: d.launcher,
      id: d.id,
      amount: d.amount.toString(),
      status: d.status,
      txHash: d.txHash,
      error: d.error,
    })
  try {
    const { rows } = await client.query<{ ok: boolean }>(
      "select pg_try_advisory_lock(hashtext($1)) as ok",
      [LOCK_KEY]
    )
    if (!rows[0]?.ok) return { skipped: "busy", draws: [] }
    try {
      const open = await db
        .select()
        .from(studioDraws)
        .where(
          and(
            inArray(studioDraws.status, ["pending", "sent"]),
            opts.launcher
              ? eq(studioDraws.launcher, normAddress(opts.launcher))
              : undefined
          )
        )
      for (const d of open) push(await resolveDraw(d, log))

      const min = opts.minAmount ?? usd(SETTLE_MIN_USD)
      const candidates = await db
        .select({ launcher: generations.launcher })
        .from(generations)
        .where(
          and(
            eq(generations.status, "succeeded"),
            isNull(generations.drawId),
            isNull(generations.drawnAt),
            opts.launcher
              ? eq(generations.launcher, normAddress(opts.launcher))
              : undefined
          )
        )
        .groupBy(generations.launcher)
        .having(sql`sum(${generations.cost}) >= ${min.toString()}::numeric`)
      for (const { launcher } of candidates) {
        try {
          const d = await recordBatch(launcher, min, opts.trigger ?? "schedule")
          if (d) push(await signAndSend(d, log))
        } catch (err) {
          log(
            `[studio] settle ${launcher} error:`,
            err instanceof Error ? err.message : err
          )
        }
      }
    } finally {
      await client
        .query("select pg_advisory_unlock(hashtext($1))", [LOCK_KEY])
        .catch(() => {})
    }
  } finally {
    client.release()
  }
  // Re-read final states for the report.
  if (out.draws.length) {
    const fresh = await db
      .select()
      .from(studioDraws)
      .where(
        inArray(
          studioDraws.id,
          out.draws.map((d) => d.id)
        )
      )
    out.draws = fresh.map((d) => ({
      launcher: d.launcher,
      id: d.id,
      amount: d.amount.toString(),
      status: d.status,
      txHash: d.txHash,
      error: d.error,
    }))
  }
  return out
}
