import { cn } from "@/lib/utils"

/**
 * The BNB Chain mark (brand yellow on both themes). Decorative: the parent supplies the label.
 *   <BnbChainLogo className="size-4" />
 */
export function BnbChainLogo({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 126.61 126.61"
      aria-hidden
      focusable="false"
      className={cn("size-4 shrink-0", className)}
    >
      <g fill="#F0B90B">
        <path d="M38.73 53.2 63.32 28.62l24.6 24.6 14.3-14.31L63.32 0 24.42 38.9z" />
        <path d="M0 63.31 14.3 49l14.31 14.31-14.31 14.3z" />
        <path d="m38.73 73.41 24.59 24.59 24.6-24.6 14.31 14.29-38.91 38.92-38.91-38.9z" />
        <path d="m97.99 63.31 14.3-14.31 14.32 14.31-14.32 14.3z" />
        <path d="M77.83 63.3 63.32 48.78 48.81 63.29l14.51 14.51z" />
      </g>
    </svg>
  )
}
