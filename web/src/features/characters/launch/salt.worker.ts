// Owner: agent C. Web Worker: mines a launch salt whose CREATE2 token address (deployer =
// Flap Portal, EIP-1167 clone of the tax token impl) ends in 7777. ~65k tries on average.
import { hexToBytes, keccak256, toHex } from "viem"
import { flapAddresses, TAX_TOKEN_INIT_CODE_HASH } from "@/contracts"

export type MinerMessage =
  | { type: "progress"; tries: number; rate: number }
  | { type: "found"; salt: `0x${string}`; tries: number }
  | { type: "error"; message: string }

const buf = new Uint8Array(85)
buf[0] = 0xff
buf.set(hexToBytes(flapAddresses.portal), 1)
buf.set(hexToBytes(TAX_TOKEN_INIT_CODE_HASH), 53)
const salt = buf.subarray(21, 53)

self.onmessage = () => {
  const started = performance.now()
  let tries = 0
  let lastReport = started
  try {
    for (;;) {
      crypto.getRandomValues(salt)
      tries++
      const h = keccak256(buf, "bytes")
      if (h[30] === 0x77 && h[31] === 0x77) {
        self.postMessage({
          type: "found",
          salt: toHex(salt),
          tries,
        } satisfies MinerMessage)
        return
      }
      if ((tries & 1023) === 0) {
        const now = performance.now()
        if (now - lastReport > 150) {
          lastReport = now
          self.postMessage({
            type: "progress",
            tries,
            rate: Math.round((tries * 1000) / (now - started)),
          } satisfies MinerMessage)
        }
      }
      if (tries > 3_000_000)
        throw new Error("No vanity salt found after 3M tries")
    }
  } catch (err) {
    self.postMessage({
      type: "error",
      message: err instanceof Error ? err.message : String(err),
    } satisfies MinerMessage)
  }
}
