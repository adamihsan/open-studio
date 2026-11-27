import { useWalletAccount } from "@/hooks/use-wallet-account"
import type { Abi, ContractFunctionArgs, ContractFunctionName } from "viem"
import type { SimulateContractParameters } from "wagmi/actions"
import { Button } from "@/components/ui/button"
import { Spinner } from "@/components/ui/spinner"
import { useTx, type TxOptions } from "@/hooks/use-tx"
import type { wagmiConfig } from "@/lib/wagmi"

type WriteMutability = "nonpayable" | "payable"

/**
 * One-click contract write with built-in simulate/confirm/toast flow (see useTx).
 *
 *   <TxButton
 *     tx={() => ({ address, abi, functionName: "pledge", args: [amount] })}
 *     options={{ success: "Pledged!", onSuccess: refetch }}
 *   >Pledge</TxButton>
 *
 * `tx` is a function so args are read at click time. Return null to abort.
 */
export function TxButton<
  const abi extends Abi | ReadonlyArray<unknown>,
  functionName extends ContractFunctionName<abi, WriteMutability>,
  args extends ContractFunctionArgs<abi, WriteMutability, functionName>,
>({
  tx,
  options,
  children,
  disabled,
  ...buttonProps
}: Omit<React.ComponentProps<typeof Button>, "onClick"> & {
  tx: () => SimulateContractParameters<
    abi,
    functionName,
    args,
    typeof wagmiConfig
  > | null
  options?: TxOptions
}) {
  const { isConnected } = useWalletAccount()
  const { send, isPending, status } = useTx()
  const pendingText =
    status === "signing"
      ? "Confirm in wallet…"
      : status === "confirming"
        ? "Confirming…"
        : "Preparing…"
  return (
    <Button
      {...buttonProps}
      disabled={disabled || isPending || !isConnected}
      onClick={async () => {
        const params = tx()
        if (params) await send(params as never, options)
      }}
    >
      {isPending ? (
        <>
          <Spinner data-icon="inline-start" />
          {pendingText}
        </>
      ) : (
        children
      )}
    </Button>
  )
}
