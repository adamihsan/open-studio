import { cn } from "@/lib/utils"

/**
 * Open Studio mark: the owner's 1-bit pixel-art profile (glasses, brush behind the ear) on its
 * black background, in a rounded square (23% corner radius) that fills the box. The PNGs are
 * rendered at the exact device sizes (28/56/84 px) from the source art; see
 * public/logo-mark*.png. In dark mode a thin ring in the border colour keeps the black tile's
 * edge visible on the near-black header.
 */
export function LogoMark({ className }: { className?: string }) {
  return (
    <img
      src="/logo-mark.png"
      srcSet="/logo-mark@2x.png 2x, /logo-mark@3x.png 3x"
      width={28}
      height={28}
      alt=""
      aria-hidden
      draggable={false}
      className={cn(
        "size-7 shrink-0 rounded-[23%] [image-rendering:pixelated] dark:ring-1 dark:ring-border",
        className
      )}
    />
  )
}

export function Logo({ className }: { className?: string }) {
  return (
    <span className={cn("inline-flex items-center gap-2", className)}>
      <LogoMark />
      <span className="text-[0.95rem] leading-none font-medium tracking-tight">
        Open Studio
      </span>
    </span>
  )
}
