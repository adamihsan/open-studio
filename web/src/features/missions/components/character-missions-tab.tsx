// Owner: agent E. "Missions" tab on the character page (/c/$launcher?tab=missions): Mission Vault budget,
// "Collect tax", and this character's missions.
import { useQuery } from "@tanstack/react-query"
import { Link } from "@tanstack/react-router"
import { PlusIcon, TrophyIcon } from "lucide-react"
import { EmptyState } from "@/components/shared/empty-state"
import { SectionHeader } from "@/components/shared/section-header"
import { Button } from "@/components/ui/button"
import { Skeleton } from "@/components/ui/skeleton"
import { useSession } from "@/lib/session"
import { characterMissionsQuery } from "../functions"
import { MissionRows, MissionRowsSkeleton } from "./mission-rows"
import { useVaultBudget, VaultBudgetPanel } from "./vault-budget"

const isAddr = (a: string) => /^0x[0-9a-fA-F]{40}$/.test(a)

export function CharacterMissionsTab({ launcher }: { launcher: string }) {
  const valid = isAddr(launcher)
  const q = useQuery({ ...characterMissionsQuery(launcher), enabled: valid })
  const { user } = useSession()
  const v = q.data
  const budget = useVaultBudget(v?.vault, v?.taxProcessor)

  if (!valid || (q.isSuccess && !v)) {
    return (
      <EmptyState
        icon={TrophyIcon}
        title="No Mission Vault yet"
        description="Once the character launches, 70% of trading tax and 30% of supply fund missions here."
      />
    )
  }
  if (q.isError) {
    return <EmptyState icon={TrophyIcon} title="Could not load missions" description={q.error.message} />
  }
  if (!v) {
    return (
      <div className="flex flex-col gap-6">
        <Skeleton className="h-32 w-full rounded-lg" />
        <MissionRowsSkeleton rows={2} />
      </div>
    )
  }
  const isCreator = !!user && user.address.toLowerCase() === v.creator.toLowerCase()
  return (
    <div className="flex flex-col gap-8">
      <VaultBudgetPanel
        vault={v.vault}
        taxProcessor={v.taxProcessor}
        symbol={v.symbol}
        budget={budget}
      />
      <section className="flex flex-col gap-4">
        <SectionHeader
          title="Missions"
          description="Post about the character on X; the best posts win USD and tokens from the vault."
          action={
            isCreator ? (
              <Button size="sm" variant="outline" asChild>
                <Link to="/creator" hash={v.vault}>
                  <PlusIcon data-icon="inline-start" />
                  New mission
                </Link>
              </Button>
            ) : null
          }
        />
        {v.missions.length ? (
          <MissionRows missions={v.missions} showCharacter={false} />
        ) : (
          <EmptyState
            icon={TrophyIcon}
            title="No missions yet"
            description="When the creator opens a mission (e.g. most views on X), it appears here."
          />
        )}
      </section>
    </div>
  )
}
