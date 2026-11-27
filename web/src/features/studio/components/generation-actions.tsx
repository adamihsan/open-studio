import { CheckIcon, DownloadIcon, LinkIcon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { useCopy } from "@/hooks/use-copy"
import { postDropOnXUrl, shareOnXUrl } from "../config"
import type { GenerationDto } from "../types"

export function shareUrl(g: Pick<GenerationDto, "shareCode">) {
  const origin = typeof window === "undefined" ? "" : window.location.origin
  return `${origin}/studio?g=${g.shareCode}`
}

function fileName(g: GenerationDto) {
  const ext = g.outputUrl?.split(".").pop()?.split("?")[0] ?? "png"
  return `${g.character.symbol.toLowerCase()}-${g.shareCode}.${ext}`
}

export function XLogo(props: React.SVGProps<SVGSVGElement>) {
  return (
    <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden {...props}>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  )
}

export function GenerationActions({
  g,
  size = "sm",
}: {
  g: GenerationDto
  size?: "sm" | "default"
}) {
  const { copy, copied } = useCopy()
  if (g.status !== "succeeded" || !g.outputUrl) return null
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Button variant="default" size={size} asChild>
        <a
          href={
            g.caption
              ? postDropOnXUrl(g.caption)
              : shareOnXUrl({
                  symbol: g.character.symbol,
                  name: g.character.name,
                  kind: g.kind,
                  url: shareUrl(g),
                })
          }
          title={
            g.caption
              ? "Opens X with the caption filled in. Download the media and attach it to the post."
              : undefined
          }
          target="_blank"
          rel="noreferrer"
        >
          <XLogo data-icon="inline-start" className="size-3.5" />
          {g.caption ? "Post on X" : "Share on X"}
        </a>
      </Button>
      <Button variant="outline" size={size} asChild>
        <a href={g.outputUrl} download={fileName(g)}>
          <DownloadIcon data-icon="inline-start" />
          Download
        </a>
      </Button>
      <Button
        variant="ghost"
        size={size}
        onClick={() => copy(shareUrl(g), "Link copied")}
      >
        {copied ? (
          <CheckIcon data-icon="inline-start" />
        ) : (
          <LinkIcon data-icon="inline-start" />
        )}
        Copy link
      </Button>
    </div>
  )
}
