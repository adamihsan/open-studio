import { cn } from "@/lib/utils"

const widths = {
  narrow: "max-w-3xl",
  default: "max-w-6xl",
  wide: "max-w-7xl",
  full: "max-w-none",
} as const

/** Standard page gutter + max width. Every route body should sit in one. */
export function PageContainer({
  size = "default",
  className,
  ...props
}: React.ComponentProps<"div"> & { size?: keyof typeof widths }) {
  return (
    <div
      className={cn(
        "mx-auto w-full px-4 py-8 sm:px-6 md:py-12 lg:px-8",
        widths[size],
        className
      )}
      {...props}
    />
  )
}
