import type { LucideIcon } from "lucide-react"
import { ConstructionIcon } from "lucide-react"
import { Badge } from "@/components/ui/badge"
import { PageContainer } from "./page-container"
import { SectionHeader } from "./section-header"
import { EmptyState } from "./empty-state"

/** Temporary body for stub routes. Feature agents delete it when they build the page. */
export function FeaturePlaceholder({
  eyebrow,
  title,
  description,
  owner,
  icon = ConstructionIcon,
  children,
}: {
  eyebrow?: string
  title: string
  description?: string
  owner: string
  icon?: LucideIcon
  children?: React.ReactNode
}) {
  return (
    <PageContainer className="flex flex-col gap-8">
      <SectionHeader
        as="h1"
        eyebrow={eyebrow}
        title={title}
        description={description}
        action={
          <Badge variant="outline" className="font-mono">
            owner: {owner}
          </Badge>
        }
      />
      {children ?? (
        <EmptyState
          icon={icon}
          title="Coming together"
          description={`This page is being built by ${owner}.`}
        />
      )}
    </PageContainer>
  )
}
