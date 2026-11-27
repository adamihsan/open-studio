/** Turns viem / wallet errors into short human messages. */
import {
  BaseError,
  ContractFunctionRevertedError,
  InsufficientFundsError,
  UserRejectedRequestError,
} from "viem"

export interface DecodedTxError {
  /** Short message for a toast. */
  message: string
  /** Custom error name from the ABI, e.g. "TargetNotReached", when available. */
  errorName?: string
  args?: ReadonlyArray<unknown>
  userRejected: boolean
}

/** Optional per-error copy: decodeTxError(err, { TargetNotReached: "Funding target not met yet" }) */
export type ErrorMessages = Record<
  string,
  string | ((args: ReadonlyArray<unknown>) => string)
>

export function decodeTxError(
  err: unknown,
  messages: ErrorMessages = {}
): DecodedTxError {
  if (err instanceof BaseError) {
    if (err.walk((e) => e instanceof UserRejectedRequestError)) {
      return { message: "Request rejected in wallet", userRejected: true }
    }
    const revert = err.walk((e) => e instanceof ContractFunctionRevertedError)
    if (revert instanceof ContractFunctionRevertedError) {
      const name = revert.data?.errorName
      const args = revert.data?.args ?? []
      if (name) {
        const custom = messages[name]
        const message =
          typeof custom === "function"
            ? custom(args)
            : (custom ?? `Transaction reverted: ${humanize(name)}`)
        return { message, errorName: name, args, userRejected: false }
      }
      if (revert.reason) {
        return {
          message: `Transaction reverted: ${revert.reason}`,
          userRejected: false,
        }
      }
    }
    if (err.walk((e) => e instanceof InsufficientFundsError)) {
      return { message: "Insufficient funds for gas", userRejected: false }
    }
    return { message: err.shortMessage || err.message, userRejected: false }
  }
  if (err instanceof Error) {
    if (/user rejected|denied/i.test(err.message)) {
      return { message: "Request rejected in wallet", userRejected: true }
    }
    return { message: err.message, userRejected: false }
  }
  return { message: String(err), userRejected: false }
}

function humanize(name: string) {
  return name.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/_/g, " ")
}
