/**
 * useTx: simulate -> write -> wait for receipt -> toast (with explorer link), with
 * revert-reason decoding. Switches the wallet to the app chain first if needed.
 *
 *   const tx = useTx()
 *   await tx.send(
 *     { address: launcher, abi: launcherAbi, functionName: "pledge", args: [amount] },
 *     {
 *       pending: "Pledging…",
 *       success: "Pledged!",
 *       errors: { TargetReached: "This character is already funded" },
 *       onSuccess: (receipt) => queryClient.invalidateQueries(...),
 *     }
 *   )
 *   tx.status // "idle" | "simulating" | "signing" | "confirming" | "success" | "error"
 *
 * `send` resolves to the receipt, or null on failure (the error is toasted and stored in
 * `tx.error`). Pass `{ throwOnError: true }` to get the error thrown instead.
 */
import { useCallback, useState } from "react"
import { useConfig } from "wagmi"
import {
  getAccount,
  simulateContract,
  switchChain,
  waitForTransactionReceipt,
  writeContract,
} from "wagmi/actions"
import type {
  Abi,
  ContractFunctionArgs,
  ContractFunctionName,
  Hash,
  TransactionReceipt,
} from "viem"
import type { SimulateContractParameters } from "wagmi/actions"
import { toast } from "sonner"
import { APP_CHAIN_ID, EXPLORER_AVAILABLE, explorerTxUrl } from "@/lib/chain"
import {
  decodeTxError,
  type DecodedTxError,
  type ErrorMessages,
} from "@/lib/tx-errors"
import type { wagmiConfig } from "@/lib/wagmi"

export type TxStatus =
  "idle" | "simulating" | "signing" | "confirming" | "success" | "error"

export interface TxOptions {
  /** Toast while waiting for confirmation. */
  pending?: string
  /** Toast on success. Set false to suppress. */
  success?: string | false
  /** Custom messages for ABI custom errors, keyed by error name. */
  errors?: ErrorMessages
  onSuccess?: (receipt: TransactionReceipt) => void | Promise<void>
  onError?: (error: DecodedTxError) => void
  throwOnError?: boolean
}

type WriteMutability = "nonpayable" | "payable"

export function useTx() {
  const config = useConfig()
  const [status, setStatus] = useState<TxStatus>("idle")
  const [hash, setHash] = useState<Hash | undefined>()
  const [receipt, setReceipt] = useState<TransactionReceipt | undefined>()
  const [error, setError] = useState<DecodedTxError | undefined>()

  const send = useCallback(
    async <
      const abi extends Abi | ReadonlyArray<unknown>,
      functionName extends ContractFunctionName<abi, WriteMutability>,
      args extends ContractFunctionArgs<abi, WriteMutability, functionName>,
    >(
      params: SimulateContractParameters<
        abi,
        functionName,
        args,
        typeof wagmiConfig
      >,
      opts: TxOptions = {}
    ): Promise<TransactionReceipt | null> => {
      setError(undefined)
      setReceipt(undefined)
      setHash(undefined)
      const toastId = toast.loading(opts.pending ?? "Preparing transaction…")
      try {
        const account = getAccount(config)
        if (!account.isConnected) throw new Error("Connect a wallet first")
        if (account.chainId !== APP_CHAIN_ID) {
          await switchChain(config, { chainId: APP_CHAIN_ID })
        }

        setStatus("simulating")
        const { request } = await simulateContract(config, {
          ...params,
          account: account.address,
        } as never)

        setStatus("signing")
        toast.loading("Confirm in your wallet…", { id: toastId })
        const txHash = await writeContract(config, request as never)
        setHash(txHash)

        setStatus("confirming")
        toast.loading(opts.pending ?? "Waiting for confirmation…", {
          id: toastId,
          ...txLink(txHash),
        })
        const rcpt = await waitForTransactionReceipt(config, { hash: txHash })
        setReceipt(rcpt)
        if (rcpt.status !== "success") throw new Error("Transaction reverted")

        setStatus("success")
        if (opts.success === false) toast.dismiss(toastId)
        else
          toast.success(opts.success ?? "Transaction confirmed", {
            id: toastId,
            ...txLink(txHash),
          })
        await opts.onSuccess?.(rcpt)
        return rcpt
      } catch (err) {
        const decoded = decodeTxError(err, opts.errors)
        setError(decoded)
        setStatus("error")
        if (decoded.userRejected) toast.dismiss(toastId)
        else toast.error(decoded.message, { id: toastId })
        opts.onError?.(decoded)
        if (opts.throwOnError) throw err
        return null
      }
    },
    [config]
  )

  const reset = useCallback(() => {
    setStatus("idle")
    setHash(undefined)
    setReceipt(undefined)
    setError(undefined)
  }, [])

  return {
    send,
    reset,
    status,
    hash,
    receipt,
    error,
    isPending:
      status === "simulating" ||
      status === "signing" ||
      status === "confirming",
  }
}

function txLink(hash: Hash) {
  if (!EXPLORER_AVAILABLE) return { description: `tx ${hash.slice(0, 10)}…` }
  return {
    action: {
      label: "View",
      onClick: () => window.open(explorerTxUrl(hash), "_blank", "noopener"),
    },
  }
}
