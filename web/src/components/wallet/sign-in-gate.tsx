import { LockKeyholeIcon } from "lucide-react"
import { EmptyState } from "@/components/shared/empty-state"
import { Skeleton } from "@/components/ui/skeleton"
import { useSession, type SessionUser } from "@/lib/session"
import { WalletButton } from "./wallet-button"

/**
 * Renders children only for a signed-in (optionally admin) user; otherwise a sign-in prompt.
 *   <SignInGate>{(user) => <Dashboard user={user} />}</SignInGate>
 */
export function SignInGate({
  children,
  requireAdmin,
  title = "Sign in to continue",
  description = "Connect your wallet and sign a message to access this page.",
}: {
  children: React.ReactNode | ((user: SessionUser) => React.ReactNode)
  requireAdmin?: boolean
  title?: string
  description?: string
}) {
  const { user, isLoading } = useSession()
  if (isLoading) return <Skeleton className="h-64 w-full rounded-2xl" />
  if (!user) {
    return (
      <EmptyState
        icon={LockKeyholeIcon}
        title={title}
        description={description}
        action={<WalletButton />}
      />
    )
  }
  if (requireAdmin && !user.isAdmin) {
    return (
      <EmptyState
        icon={LockKeyholeIcon}
        title="Admins only"
        description="Your address is not in ADMIN_ADDRESSES."
      />
    )
  }
  return <>{typeof children === "function" ? children(user) : children}</>
}
