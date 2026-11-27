// Owner: agent C. Launch wizard (character details, variant images, funding target, review + tx).
import { createFileRoute } from "@tanstack/react-router"
import { RocketIcon } from "lucide-react"
import { PageContainer } from "@/components/shared/page-container"
import { SectionHeader } from "@/components/shared/section-header"
import { EmptyState } from "@/components/shared/empty-state"
import { SignInGate } from "@/components/wallet/sign-in-gate"
import { deployment } from "@/lib/chain"
import { LaunchWizard } from "@/features/characters/launch/launch-wizard"

export const Route = createFileRoute("/launch")({
  staticData: {
    seo: {
      title: "Launch a character",
      description:
        "Launch a character as a token on BNB Chain. Fans pledge toward a target; when it is reached, the token and its PancakeSwap pool go live.",
    },
  },
  component: LaunchPage,
})

function LaunchPage() {
  return (
    <PageContainer className="flex flex-col gap-10">
      <SectionHeader
        as="h1"
        eyebrow="Launch"
        title="Launch a character"
        description="Fans pledge test USD toward your target. The pledge that reaches it launches a tax token and its PancakeSwap pool on Flap's Pool Launch."
      />
      {!deployment ? (
        <EmptyState
          icon={RocketIcon}
          title="Contracts not deployed"
          description="Run pnpm dev:chain (local) or the testnet deploy, then reload."
        />
      ) : (
        <SignInGate
          title="Sign in to launch"
          description="Connect your wallet and sign a message. The wallet that sends the launch transaction is the creator."
        >
          {(user) => <LaunchWizard user={user} />}
        </SignInGate>
      )}
    </PageContainer>
  )
}
