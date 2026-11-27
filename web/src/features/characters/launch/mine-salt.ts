// Owner: agent C. Runs salt.worker.ts off the main thread; verifies the result with
// predictTokenAddress. Falls back to the main thread (chunked) if workers are unavailable.
import { bytesToHex, type Address, type Hex } from "viem"
import {
  isVanityTokenAddress,
  mineLaunchSalt,
  predictTokenAddress,
} from "@/contracts"
import type { MinerMessage } from "./salt.worker"

export interface MineProgress {
  tries: number
  rate: number
}

export function mineSalt(
  onProgress: (p: MineProgress) => void,
  signal?: AbortSignal
): Promise<{ salt: Hex; token: Address; tries: number }> {
  return new Promise((resolve, reject) => {
    let worker: Worker
    try {
      worker = new Worker(new URL("./salt.worker.ts", import.meta.url), {
        type: "module",
      })
    } catch {
      // Main-thread fallback (blocks briefly in chunks).
      setTimeout(() => {
        try {
          const r = mineLaunchSalt(() =>
            bytesToHex(crypto.getRandomValues(new Uint8Array(32)))
          )
          resolve({ ...r, tries: 0 })
        } catch (e) {
          reject(e instanceof Error ? e : new Error(String(e)))
        }
      }, 0)
      return
    }
    const stop = () => worker.terminate()
    signal?.addEventListener("abort", () => {
      stop()
      reject(new DOMException("Aborted", "AbortError"))
    })
    worker.onmessage = (e: MessageEvent<MinerMessage>) => {
      const m = e.data
      if (m.type === "progress") onProgress({ tries: m.tries, rate: m.rate })
      else if (m.type === "found") {
        stop()
        const token = predictTokenAddress(m.salt)
        if (!isVanityTokenAddress(token)) {
          reject(new Error("Mined salt does not produce a 7777 address"))
          return
        }
        resolve({ salt: m.salt, token, tries: m.tries })
      } else {
        stop()
        reject(new Error(m.message))
      }
    }
    worker.onerror = (e) => {
      stop()
      reject(new Error(e.message || "Salt worker failed"))
    }
    worker.postMessage("start")
  })
}
