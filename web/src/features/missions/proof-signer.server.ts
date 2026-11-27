// Owner: agent E. Signs the XGeneralProof that MissionVault.join() passes to the X verifier.
// Implementation is chosen from deployment.xVerifierKind:
//   - "mock":     MockXVerifier (local): accepts any bytes.
//   - "platform": PlatformXVerifier: EIP-712 typed data signed by the platform wallet
//                 (platformXProofTypedData from @/contracts).
//   - "external": a verifier we cannot sign for (e.g. Flap's oracle): unsupported.
import "@tanstack/react-start/server-only"
import type { Hex } from "viem"
import { platformXProofTypedData, type XGeneralProofMessage } from "@/contracts"
import { APP_CHAIN_ID, requireDeployment } from "@/lib/chain"
import { httpError } from "@/server/auth"
import { getPlatformAccount } from "@/server/chain"

export type XProof = XGeneralProofMessage

export interface ProofSigner {
  kind: "mock" | "platform"
  sign: (proof: XProof) => Promise<Hex>
}

const mockSigner: ProofSigner = {
  kind: "mock",
  sign: async () => "0x00",
}

const platformSigner: ProofSigner = {
  kind: "platform",
  sign: async (proof) => {
    const d = requireDeployment()
    const account = getPlatformAccount()
    if (!account.signTypedData) throw new Error("Platform account cannot sign typed data")
    return account.signTypedData(platformXProofTypedData(APP_CHAIN_ID, d.xVerifier, proof))
  },
}

export function getProofSigner(): ProofSigner {
  const kind = requireDeployment().xVerifierKind
  if (kind === "mock") return mockSigner
  if (kind === "platform") return platformSigner
  throw httpError(
    501,
    "This deployment uses an external X verifier that the platform cannot sign proofs for; joining is unavailable"
  )
}
