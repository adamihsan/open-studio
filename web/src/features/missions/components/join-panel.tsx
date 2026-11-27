// Owner: agent E. Join a mission (submit an X post) and claim rewards. Chain reads are the source of truth.
import { useWalletAccount } from "@/hooks/use-wallet-account"
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query"
import { CheckCircle2Icon, DownloadIcon, ExternalLinkIcon, GiftIcon, ImageIcon } from "lucide-react"
import { useState } from "react"
import { toast } from "sonner"
import type { Address } from "viem"
import { useReadContracts } from "wagmi"
import { missionVaultAbi } from "@/contracts"
import { MediaThumb } from "@/components/shared/media-card"
import { TokenAmount } from "@/components/shared/token-amount"
import { TxButton } from "@/components/shared/tx-button"
import { Button } from "@/components/ui/button"
import { Field, FieldDescription, FieldGroup, FieldLabel } from "@/components/ui/field"
import { Input } from "@/components/ui/input"
import { Skeleton } from "@/components/ui/skeleton"
import { Spinner } from "@/components/ui/spinner"
import { WalletButton } from "@/components/wallet/wallet-button"
import { useTx } from "@/hooks/use-tx"
import { useSession } from "@/lib/session"
import { cn } from "@/lib/utils"
import { QUOTE_SYMBOL, tweetIntentUrl } from "../lib"
import type { MissionSummary } from "../missions.server"
import { myGenerationsQuery, prepareJoinFn } from "../functions"
import { DevTweetHelper, useMyX, XAccountPanel, XLogo } from "./x-account"

const JOIN_ERRORS = {
  AlreadyJoined: "This wallet already joined the mission",
  XAccountAlreadyJoined: "This X account already joined the mission",
  TweetAlreadyUsed: "That post was already used",
  MissionEnded: "The mission has ended",
  MissionNotOpen: "The mission is closed",
  WrongJoinCode: "Join code mismatch (wrong wallet?)",
  InvalidProof: "The X verifier rejected the proof",
}

export function useMissionChainState(vault: Address, missionId: bigint) {
  const { address } = useWalletAccount()
  const q = useReadContracts({
    allowFailure: true,
    contracts: address
      ? [
          { address: vault, abi: missionVaultAbi, functionName: "hasJoined", args: [missionId, address] },
          { address: vault, abi: missionVaultAbi, functionName: "claimable", args: [missionId, address] },
          { address: vault, abi: missionVaultAbi, functionName: "joinCode", args: [missionId, address] },
        ]
      : [],
    query: { enabled: !!address, refetchInterval: 8_000 },
  })
  const claim = q.data?.[1]?.result
  return {
    address,
    isLoading: !!address && q.isPending,
    joined: q.data?.[0]?.result,
    claimQuote: claim?.[0] ?? 0n,
    claimTokens: claim?.[1] ?? 0n,
    claimed: claim?.[2] ?? false,
    joinCode: q.data?.[2]?.result,
    refetch: q.refetch,
  }
}

function Step({ n, done, title, children }: { n: number; done?: boolean; title: string; children?: React.ReactNode }) {
  return (
    <div className="flex gap-3">
      <span
        className={cn(
          "flex size-5 shrink-0 items-center justify-center rounded-full border font-mono text-[0.7rem]",
          done ? "border-success/40 bg-success/10 text-success" : "text-muted-foreground"
        )}
      >
        {done ? "✓" : n}
      </span>
      <div className="flex min-w-0 flex-1 flex-col gap-2">
        <span className={cn("text-sm font-medium", done && "text-muted-foreground")}>{title}</span>
        {children}
      </div>
    </div>
  )
}

export function JoinPanel({ mission, xMode }: { mission: MissionSummary; xMode: string }) {
  const qc = useQueryClient()
  const { user, isLoading: sessionLoading } = useSession()
  const myX = useMyX()
  const vault = mission.vault as Address
  const missionId = BigInt(mission.missionId)
  const chain = useMissionChainState(vault, missionId)
  const gens = useQuery({ ...myGenerationsQuery(mission.character.launcher), enabled: !!user })
  const [url, setUrl] = useState("")
  const [generationId, setGenerationId] = useState<string | null>(null)
  const tx = useTx()

  const walletMismatch =
    !!user && !!chain.address && user.address.toLowerCase() !== chain.address.toLowerCase()
  const linked = myX.data?.linked

  const submit = useMutation({
    mutationFn: async () => {
      const r = await prepareJoinFn({
        data: { vault, missionId: mission.missionId, tweetUrl: url, generationId },
      })
      const receipt = await tx.send(
        {
          address: vault,
          abi: missionVaultAbi,
          functionName: "join",
          args: [
            missionId,
            {
              tweetId: BigInt(r.proof.tweetId),
              xHandle: r.proof.xHandle,
              xId: BigInt(r.proof.xId),
              substring: r.proof.substring,
            },
            r.signature,
          ],
        },
        { pending: "Joining the mission…", success: "You're in! Your entry is on-chain.", errors: JOIN_ERRORS }
      )
      if (receipt) {
        setUrl("")
        await chain.refetch()
        await qc.invalidateQueries({ queryKey: ["missions"] })
      }
    },
    onError: (e) => toast.error(e instanceof Error ? e.message : "Could not verify the post"),
  })

  const selectedGen = gens.data?.find((g) => g.id === generationId)
  const tags = mission.hashtags.join(" ")
  const ticker = mission.character.symbol ? `$${mission.character.symbol}` : mission.character.name
  // A drop carries a caption written for it: prefill that. The media itself cannot be attached
  // through an intent link, so the poster downloads the file and adds it in X's composer.
  const fallbackText = `${mission.character.name} ${ticker} ${tags}`.trim()
  const postText = selectedGen?.caption?.trim() || fallbackText

  if (sessionLoading) {
    return (
      <Shell>
        <Skeleton className="h-32 w-full" />
      </Shell>
    )
  }
  if (!user) {
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">Sign in with your wallet to enter this mission.</p>
        <WalletButton />
      </Shell>
    )
  }
  if (walletMismatch) {
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">
          Your connected wallet differs from the signed-in one. Switch back or sign in again.
        </p>
      </Shell>
    )
  }
  if (chain.isLoading || myX.isPending) {
    return (
      <Shell>
        <Skeleton className="h-32 w-full" />
      </Shell>
    )
  }
  if (chain.joined) {
    return (
      <Shell>
        <div className="flex items-start gap-3">
          <CheckCircle2Icon className="mt-0.5 size-5 text-success" />
          <div className="flex flex-col gap-1">
            <span className="text-sm font-medium">You're in</span>
            <span className="text-sm text-muted-foreground">
              Your post is on the leaderboard. Metrics refresh automatically until the deadline.
            </span>
            {chain.joinCode ? (
              <span className="text-xs text-muted-foreground">
                Entry code <code className="font-mono">{chain.joinCode}</code>
              </span>
            ) : null}
          </div>
        </div>
      </Shell>
    )
  }

  return (
    <Shell>
      <Step n={1} done={!!linked} title={linked ? `X account @${linked.xHandle}` : "Link your X account"}>
        {!linked ? <XAccountPanel compact returnTo={`/missions/${mission.vault}/${mission.missionId}`} /> : null}
      </Step>
      <Step n={2} title={`Post about ${mission.character.name} on X`}>
        {gens.data && gens.data.length > 0 ? (
          <div className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">Optional: which of your generations or studio drops does it use?</span>
            <div className="flex flex-wrap gap-1.5">
              {gens.data.slice(0, 8).map((g) => (
                <button
                  key={g.id}
                  type="button"
                  onClick={() => setGenerationId(generationId === g.id ? null : g.id)}
                  className={cn(
                    "rounded-md ring-offset-2 ring-offset-background outline-none focus-visible:ring-2",
                    generationId === g.id ? "ring-2 ring-primary" : "opacity-80 hover:opacity-100"
                  )}
                  aria-pressed={generationId === g.id}
                  aria-label={g.prompt}
                >
                  <MediaThumb src={g.url} kind={g.kind === "video" ? "video" : "image"} seed={g.id} className="size-11 rounded-md" />
                </button>
              ))}
            </div>
          </div>
        ) : gens.data ? (
          <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <ImageIcon className="size-3.5" /> Tip: make art of the character in the Studio first.
          </span>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="outline" size="sm" asChild>
            <a href={tweetIntentUrl(postText)} target="_blank" rel="noreferrer">
              <XLogo />
              Post on X
              <ExternalLinkIcon data-icon="inline-end" />
            </a>
          </Button>
          {selectedGen?.url ? (
            <Button variant="ghost" size="sm" asChild>
              <a href={selectedGen.url} download>
                <DownloadIcon data-icon="inline-start" />
                Download to attach
              </a>
            </Button>
          ) : null}
        </div>
      </Step>
      <Step n={3} title="Submit your post">
        <FieldGroup className="gap-2">
          <Field>
            <FieldLabel htmlFor="entry-url" className="sr-only">
              Post link
            </FieldLabel>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="entry-url"
                value={url}
                onChange={(e) => setUrl(e.target.value)}
                placeholder="https://x.com/you/status/…"
                className="font-mono text-xs"
                disabled={!linked}
              />
              <Button onClick={() => submit.mutate()} disabled={!linked || !url || submit.isPending || tx.isPending}>
                {submit.isPending ? <Spinner data-icon="inline-start" /> : null}
                {tx.status === "signing" ? "Confirm in wallet…" : tx.status === "confirming" ? "Joining…" : "Submit entry"}
              </Button>
            </div>
            <FieldDescription>
              We check the post on X: it must be yours, posted after the mission opened, and not used before.
            </FieldDescription>
          </Field>
          {xMode === "dev_stub" && linked ? (
            <DevTweetHelper
              label="Fill a test post as me"
              fixedHandle={linked.xHandle}
              onUrl={setUrl}
            />
          ) : null}
        </FieldGroup>
      </Step>
    </Shell>
  )
}

function Shell({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-col gap-5 rounded-lg border bg-card p-4">{children}</div>
}

export function ClaimPanel({ mission }: { mission: MissionSummary }) {
  const qc = useQueryClient()
  const chain = useMissionChainState(mission.vault as Address, BigInt(mission.missionId))
  if (!chain.address || chain.isLoading) return null
  if (chain.claimQuote === 0n && chain.claimTokens === 0n) {
    if (!chain.joined) return null
    return (
      <Shell>
        <p className="text-sm text-muted-foreground">This mission is settled. No reward for this wallet this time.</p>
      </Shell>
    )
  }
  return (
    <Shell>
      <div className="flex items-start gap-3">
        <GiftIcon className="mt-0.5 size-5 text-primary" />
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm font-medium">{chain.claimed ? "Reward claimed" : "You won!"}</span>
          <div className="flex flex-wrap gap-x-4 text-sm">
            <TokenAmount value={chain.claimQuote} symbol={QUOTE_SYMBOL} />
            <TokenAmount value={chain.claimTokens} symbol={mission.character.symbol || "tokens"} />
          </div>
        </div>
      </div>
      {!chain.claimed ? (
        <TxButton
          className="w-full sm:w-auto"
          tx={() => ({
            address: mission.vault as Address,
            abi: missionVaultAbi,
            functionName: "claimReward",
            args: [BigInt(mission.missionId)] as const,
          })}
          options={{
            pending: "Claiming…",
            success: "Reward claimed to your wallet",
            errors: { NothingToClaim: "Nothing to claim" },
            onSuccess: async () => {
              await chain.refetch()
              await qc.invalidateQueries({ queryKey: ["missions"] })
            },
          }}
        >
          Claim reward
        </TxButton>
      ) : null}
    </Shell>
  )
}
