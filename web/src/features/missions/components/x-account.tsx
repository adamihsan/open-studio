// Link a wallet to an X account with Sign in with X, and unlink. Posting a code is offered
// only on the local dev stub, where there is no real X to sign in to.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckIcon, CopyIcon, ExternalLinkIcon, FlaskConicalIcon, UnlinkIcon } from "lucide-react"
import { Link } from "@tanstack/react-router"
import { useState } from "react"
import { toast } from "sonner"
import { Badge } from "@/components/ui/badge"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { WalletButton } from "@/components/wallet/wallet-button"
import { useCopy } from "@/hooks/use-copy"
import { invalidateSession } from "@/lib/session"
import { cn } from "@/lib/utils"
import { makeSnowflake, tweetIntentUrl } from "../lib"
import { myXQuery, startOauthLinkFn, startTweetLinkFn, unlinkXFn, verifyTweetLinkFn } from "../functions"

export function XLogo({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" aria-hidden className={cn("size-3.5 fill-current", className)}>
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" />
    </svg>
  )
}

const errMsg = (e: unknown) => (e instanceof Error ? e.message : "Something went wrong")

export function useMyX() {
  return useQuery(myXQuery)
}

/** Dev stub only: build a plausible post URL for a handle (the stub reads the author from the URL). */
export function DevTweetHelper({
  onUrl,
  label = "Fill a test post",
  fixedHandle,
}: {
  onUrl: (url: string) => void
  label?: string
  /** Post as this handle (no input). */
  fixedHandle?: string
}) {
  const [typed, setTyped] = useState("")
  const handle = fixedHandle ?? typed
  return (
    <div className="flex flex-col gap-2 rounded-md border border-dashed p-3">
      <div className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <FlaskConicalIcon className="size-3.5" />
        Dev stub X reader (no real X calls).{fixedHandle ? "" : " Any handle works."}
      </div>
      <div className="flex gap-2">
        {fixedHandle ? null : (
          <Input
            value={typed}
            onChange={(e) => setTyped(e.target.value.replace(/[^A-Za-z0-9_]/g, "").slice(0, 15))}
            placeholder="handle"
            className="h-7 font-mono text-xs"
          />
        )}
        <Button
          size="sm"
          variant="outline"
          disabled={!handle}
          onClick={() => onUrl(`https://x.com/${handle}/status/${makeSnowflake()}`)}
        >
          {label}
        </Button>
      </div>
    </div>
  )
}

export function XAccountPanel({ returnTo, compact }: { returnTo?: string; compact?: boolean }) {
  const qc = useQueryClient()
  const me = useMyX()
  const { copy, copied } = useCopy()
  const [code, setCode] = useState<string | null>(null)
  const [url, setUrl] = useState("")

  const refresh = async () => {
    await qc.invalidateQueries({ queryKey: ["missions", "my-x"] })
    await invalidateSession(qc)
  }
  const start = useMutation({
    mutationFn: () => startTweetLinkFn(),
    onSuccess: (r) => setCode(r.code),
    onError: (e) => toast.error(errMsg(e)),
  })
  const verify = useMutation({
    mutationFn: () => verifyTweetLinkFn({ data: { tweetUrl: url } }),
    onSuccess: async (r) => {
      toast.success(`Linked @${r.xHandle}`)
      setCode(null)
      setUrl("")
      await refresh()
    },
    onError: (e) => toast.error(errMsg(e)),
  })
  const oauth = useMutation({
    mutationFn: () => startOauthLinkFn({ data: { returnTo } }),
    onSuccess: (r) => {
      window.location.href = r.url
    },
    onError: (e) => toast.error(errMsg(e)),
  })
  const unlink = useMutation({
    mutationFn: () => unlinkXFn(),
    onSuccess: async () => {
      toast.success("X account unlinked")
      await refresh()
    },
    onError: (e) => toast.error(errMsg(e)),
  })

  if (me.isPending) return <Skeleton className="h-24 w-full rounded-lg" />
  if (me.isError) return <p className="text-sm text-destructive">Could not load your X account.</p>
  const d = me.data

  if (!d.signedIn) {
    return (
      <div className="flex flex-col items-start gap-3">
        <p className="text-sm text-muted-foreground">Sign in with your wallet to link an X account.</p>
        <WalletButton />
      </div>
    )
  }

  if (d.linked) {
    const blocked = d.unlinkBlockedBy
    return (
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 items-center justify-center rounded-full bg-foreground text-background">
            <XLogo />
          </span>
          <div className="flex min-w-0 flex-col">
            <a
              href={`https://x.com/${d.linked.xHandle}`}
              target="_blank"
              rel="noreferrer"
              className="truncate font-mono text-sm hover:underline"
            >
              @{d.linked.xHandle}
            </a>
            <span className="text-xs text-muted-foreground">
              linked via {d.linked.method === "oauth" ? "Sign in with X" : "test post"}
              {d.linked.source === "dev_stub" ? " (dev stub)" : ""}
            </span>
          </div>
          <Badge variant="success">
            <CheckIcon data-icon="inline-start" />
            verified
          </Badge>
        </div>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => unlink.mutate()}
          disabled={unlink.isPending || blocked.length > 0}
          aria-describedby={blocked.length ? "x-unlink-blocked" : undefined}
        >
          {unlink.isPending ? <Spinner data-icon="inline-start" /> : <UnlinkIcon data-icon="inline-start" />}
          Unlink
        </Button>
        {blocked.length ? (
          <p id="x-unlink-blocked" className="w-full text-xs text-muted-foreground">
            Unlink is unavailable while @{d.linked.xHandle} has an entry in{" "}
            {blocked.length === 1 ? "a mission" : `${blocked.length} missions`} that{" "}
            {blocked.length === 1 ? "is" : "are"} not settled yet:{" "}
            {blocked.slice(0, 3).map((b, i) => (
              <span key={`${b.vault}-${b.missionId}`}>
                {i > 0 ? ", " : ""}
                <Link
                  to="/missions/$vault/$missionId"
                  params={{ vault: b.vault, missionId: b.missionId }}
                  className="text-foreground hover:underline"
                >
                  {b.title}
                </Link>
              </span>
            ))}
            {blocked.length > 3 ? "…" : ""}. Its metrics are read from this account until the mission settles.
          </p>
        ) : null}
      </div>
    )
  }

  const postText = code ? `Verifying my X account for Open Studio: ${code}` : ""
  return (
    <div className="flex flex-col gap-4">
      {!compact ? (
        <p className="text-sm text-muted-foreground">
          Link one X account to your wallet. Mission entries must be posted from it.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {d.oauthAvailable ? (
          <Button onClick={() => oauth.mutate()} disabled={oauth.isPending}>
            {oauth.isPending ? <Spinner data-icon="inline-start" /> : <XLogo />}
            Sign in with X
          </Button>
        ) : null}
        {d.xMode === "dev_stub" && !code ? (
          <Button variant="outline" onClick={() => start.mutate()} disabled={start.isPending}>
            {start.isPending ? <Spinner data-icon="inline-start" /> : <FlaskConicalIcon data-icon="inline-start" />}
            Link a test account
          </Button>
        ) : null}
      </div>
      {d.xMode === "none" ? (
        <p className="text-xs text-muted-foreground">X reads are not configured on this server.</p>
      ) : !d.oauthAvailable && d.xMode !== "dev_stub" ? (
        <p className="text-xs text-muted-foreground">Sign in with X is not configured on this server.</p>
      ) : null}
      {code ? (
        <FieldGroup className="gap-4 rounded-lg border p-3 sm:p-4">
          <Field>
            <FieldLabel>1. Post this code from the account you want to link</FieldLabel>
            <div className="flex flex-wrap items-center gap-2">
              <code className="rounded-md bg-muted px-2 py-1 font-mono text-sm">{code}</code>
              <Button variant="ghost" size="icon-sm" aria-label="Copy code" onClick={() => copy(code, "Code copied")}>
                {copied ? <CheckIcon /> : <CopyIcon />}
              </Button>
              <Button variant="outline" size="sm" asChild>
                <a href={tweetIntentUrl(postText)} target="_blank" rel="noreferrer">
                  <XLogo />
                  Post on X
                  <ExternalLinkIcon data-icon="inline-end" />
                </a>
              </Button>
            </div>
            <FieldDescription>The code expires in 30 minutes. You can delete the post after linking.</FieldDescription>
          </Field>
          <Field>
            <FieldLabel htmlFor="x-verify-url">2. Paste the post link</FieldLabel>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="x-verify-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://x.com/you/status/…"
                className="font-mono text-xs"
              />
              <Button onClick={() => verify.mutate()} disabled={!url || verify.isPending}>
                {verify.isPending ? <Spinner data-icon="inline-start" /> : null}
                Verify
              </Button>
            </div>
          </Field>
          {d.xMode === "dev_stub" ? <DevTweetHelper onUrl={setUrl} /> : null}
        </FieldGroup>
      ) : null}
    </div>
  )
}
