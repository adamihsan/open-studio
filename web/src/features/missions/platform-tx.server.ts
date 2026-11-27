// Owner: agent E. Sends a transaction from the shared platform wallet (attester). The wallet is shared with
// other server code, so the nonce is read with blockTag "pending" and a nonce error is retried once.
import "@tanstack/react-start/server-only"
import type { Abi, ContractFunctionArgs, ContractFunctionName, Hash, TransactionReceipt } from "viem"
import { getPlatformWalletClient, getPublicClient } from "@/server/chain"

const isNonceError = (err: unknown) =>
  /nonce|replacement transaction underpriced|already known/i.test(
    err instanceof Error ? `${err.message} ${(err as { details?: string }).details ?? ""}` : String(err)
  )

export async function sendPlatformTx<
  const abi extends Abi,
  functionName extends ContractFunctionName<abi, "nonpayable" | "payable">,
>(params: {
  address: `0x${string}`
  abi: abi
  functionName: functionName
  args: ContractFunctionArgs<abi, "nonpayable" | "payable", functionName>
}): Promise<{ hash: Hash; receipt: TransactionReceipt }> {
  const wallet = getPlatformWalletClient()
  const pub = getPublicClient()
  const { request } = await pub.simulateContract({
    ...(params as never as Parameters<typeof pub.simulateContract>[0]),
    account: wallet.account,
  })
  for (let attempt = 0; ; attempt++) {
    try {
      const nonce = await pub.getTransactionCount({ address: wallet.account.address, blockTag: "pending" })
      const hash = await wallet.writeContract({ ...(request as never as object), nonce } as never)
      const receipt = await pub.waitForTransactionReceipt({ hash, timeout: 60_000 })
      if (receipt.status !== "success") throw new Error(`Transaction ${hash} reverted`)
      return { hash, receipt }
    } catch (err) {
      if (attempt === 0 && isNonceError(err)) continue
      throw err
    }
  }
}
