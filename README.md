<p align="center">
  <img src="design/hero.webp" alt="Three creators holding up a sketch, a film strip and a glowing coin" width="100%">
</p>

# Open Studio Protocol

A launchpad for character IP as a real-world asset (RWA) on BNB Chain, built on Flap's **Pool Launch** (Flap Track:
custom launch UI). A creator launches a character with a few reference images; fans pledge
a test stablecoin until the target is hit, which launches a tax token and its PancakeSwap pool
in the same transaction. Anyone can then generate on-model images and short videos of the
character in the studio, and the creator runs missions ("most views on X for a post about the
character") that pay winners in USD and tokens from the character's on-chain Mission Vault.

```
contracts/   Solidity (Foundry): launcher, vault, verifiers (see contracts/README.md)
web/         TanStack Start app + worker (pnpm workspace package "web")
```

## The character as an RWA

The asset behind every token is a character: a piece of intellectual property that exists off-chain
(a name, a description, a set of reference images). The launch ties the two together on-chain:

- the creator's wallet signs the launch and is the creator of record;
- the character's manifest (name, description, reference images) is hashed and the launcher commits
  that hash (`ManifestCommitted`), so the IP the token stands for cannot be swapped afterwards;
- the raise and the trading tax are routed by contract into that IP's own budgets: content made
  with the character (studio) and rewards for spreading it (missions).
- at launch the creator declares that they created the character or control its rights, and picks
  a licence (fan use, holder commercial, or all rights reserved). The declaration and the licence
  text go into the manifest, so the creator's own launch transaction commits them on-chain. The
  character page shows the licence as "creator-attested".

Scope, stated plainly: the rights declaration is the creator's own statement, signed by their
wallet through the manifest hash. Nothing verifies that the creator actually owns the IP, and the
licence has not had legal review. The token itself is an economic and community stake in the
character's on-chain budgets and reach; under the "holder commercial" licence, holding it is also
what the creator's licence keys commercial use to.

## The mechanism

**What makes the launch distinctive.** A fixed-price pledge turns into a live Flap pool in one
transaction: the pledge that reaches the target calls `Portal.launchTaxTokenV2`, seeds the
PancakeSwap pool and executes the whole raise split in that same transaction, so there is no
presale-then-listing gap and no one holding the raise in between. Both the raise and the trading
tax are pre-committed on-chain to the character's content (studio) and mission budgets, so
"fans fund the character" is enforced by the contracts rather than promised. Backers enter at
exactly the opening pool price: they pay R for 50% of supply and the pool opens with 0.5R
against 25% of supply, R / 500M per token either way, so there is no insider discount and no
markup.

**Supply** (1,000,000,000): 25% pool, 50% backers (claimable pro rata on the character page),
25% mission reserve (held by the Mission Vault, rewards mission winners).

**Raise split** of the target R, executed in the launch transaction (`RaiseDistributed`):

| Slice | Share | Goes to |
| --- | --- | --- |
| Liquidity | 50% | the PancakeSwap V2 pool with 25% of supply (LP burned) |
| Studio budget | 10% | the vault's studio budget, pays AI generations of the character |
| Mission budget | 10% | the vault's mission budget, pays mission winners |
| Creator | 25% | the creator, paid at launch |
| Protocol | 5% | the protocol treasury |

Each slice is `floor(R × bps / 10000)`; the rounding dust stays in the pool. The protocol shares
are deploy-time parameters and may be zero (then the raise share goes to the pool and the tax
share to missions); the UI reads them from the factories (`protocolRaiseBps()`, `poolRaiseBps()`,
`protocolRevenueBps()`). **Minimum target:** `minTargetRaise()` on the launcher factory, the Flap
Portal's pool floor (`minPoolQuote()`, 3,000 USD today) divided by the pool share and rounded up
to a whole 1,000 USD: **6,000 USD** today. Lower targets revert `TargetBelowFloor`; the wizard
reads the value live. Missed target: nothing launches and every backer refunds in full.

**After launch: 3% buy / 3% sell tax** for 365 days, per trade: creator 1.5, protocol 0.5,
studio 0.25, missions 0.25, LP 0.5 (points of the trade). On-chain the Flap fee slots are VAULT
8333 / LP 1667, and the vault splits each recognized amount creator 60% / studio 10% /
protocol 20% / missions the rest (`RevenueSplit`). Tax reaches the vault only when someone calls
the token's `TaxProcessor.dispatch()` (the worker's `missions.tax-dispatch` job does it on a
schedule; the character page, creator dashboard and Missions tab have a "Collect tax" button);
the vault books it on its next call, and its views already include the pending part.

| Piece | What it does |
| --- | --- |
| **Launcher** (`CharacterLauncher`, a Flap `LauncherBase`) | Created through `Portal.newLauncher`. Locks a mined salt so the token address ends in `7777`, collects USD pledges, and the pledge that reaches the target launches the tax token and executes the raise split above. Backers claim their tokens on the character page; after a missed deadline they refund themselves. |
| **Mission Vault** (`MissionVault`, a Flap `DirectLaunchVaultBase`) | Four USD buckets fed by the raise and the tax: the mission budget (creators open missions from it; the platform attester settles; winners claim), the studio budget (`fundStudio`, drawn by the platform operator for generations), the creator's share (`claimCreator()`, creator dashboard) and the protocol's share (`claimProtocol()`, permissionless, always pays the treasury; `/admin`). Holds the 250M token reserve; one mission may reward at most 5% of it (12.5M tokens). Anyone can `fund` / `fundStudio`. |
| **Missions** | Fans link an X account, post about the character with their join code, and join on-chain with an X proof (`PlatformXVerifier` signed by the platform on testnet, `MockXVerifier` locally). The worker takes a first metrics snapshot when the join is indexed, then polls X on a schedule; the creator can disqualify entries with a public reason; an admin snapshots or enters metrics, reviews the 50/30/20 proposal and settles. |
| **Studio** | Image (GPT Image 2.6 Flare, standard or detailed quality) and 5 s image-to-video (HeyGen, first frame = a character-consistent still) through OpenRouter, using the character's variants as references. Outputs are public (character "Gallery" tab, home "Fresh from the studio" strip, share links `/studio?g=<code>`). |

## Studio

There are no credits. Every image and video is paid from the character's own on-chain studio
budget in its Mission Vault: 10% of the raise at launch, then 0.25% of every trade.

- **Drops.** An hourly job decides how many drops a character gets today from its spendable
  budget ($5+ → 1 a day, $100+ → 2, $500+ → 3, $1,500+ → 4, $3,000+ → 6, $10,000+ → 8). For each
  drop an LLM director (Claude Sonnet through OpenRouter, `DROP_DIRECTOR_MODEL`) writes a scene and
  an X caption from the character, the creator's standing direction and open mission themes, and
  the normal image/video pipeline renders it with the character's variants as references. Anyone
  can download a drop, post it on X and submit the post to a mission.
- **Own prompts.** The creator, backers and holders of at least 100,000 tokens can prompt the
  studio themselves within a daily allowance. A character spends at most about 1/30 of its budget
  a day (40% drops, 60% community), so the budget lasts while trading refills it.
- **Settlement.** Spend is reserved off-chain at cost and reimbursed in batches by the platform
  wallet calling `drawStudio(amount, ref)` on the vault. Each batch is recorded before it is sent
  and reconciled from the `StudioDrawn` log, so a retry can never draw twice.

## Architecture

- **Web** (`web/src`): TanStack Start (React 19, SSR) with TanStack Router/Query, wagmi + viem,
  Tailwind 4 + shadcn primitives. Server functions per feature in `features/*/functions.ts`
  with server-only helpers in `*.server.ts`. Sign-in is SIWE (session cookie); the session is
  resolved in the root route so SSR and the first client render agree.
- **Worker** (`pnpm worker`, `web/src/worker`): pg-boss jobs (generations, video polling, tax
  dispatch, X metrics polling, mission index reconcile) plus a chain **indexer** that turns
  contract events into Postgres rows (characters, contributions, trades, candles, vaults,
  missions, entries). Every handler runs in a transaction with an idempotency row per log; trade
  and candle aggregates are recomputed from the trade rows, so a rescan never double-counts.
  Run exactly one worker per database.
- **Database**: Postgres 17 (Drizzle; `pnpm db:push`, no migration files in dev).
- **Media**: local disk under `.data/media`, served at `/media/*` (swap the driver in
  `web/src/lib/storage.ts` for S3/R2 in production).

## Run it locally

Requirements: node 26, pnpm 12, Docker, Foundry (for the local chain).

```bash
pnpm install
cp .env.example .env        # first time only; the repo-root .env is shared by web, worker, contracts
pnpm db:up                  # Postgres 17 in Docker on 127.0.0.1:54329 (user/pass/db: osp)
pnpm db:push                # sync the Drizzle schema
pnpm dev:chain              # anvil fork of BSC testnet on 127.0.0.1:8545 (chainId 97) + our contracts
pnpm dev                    # web app on http://localhost:3210
pnpm worker                 # jobs + chain indexer (separate terminal; one per database)
```

| What | Where |
| --- | --- |
| Web app | http://localhost:3210 |
| Postgres | `postgres://osp:osp@127.0.0.1:54329/osp` (`pnpm db:studio` for Drizzle Studio) |
| Local chain | http://127.0.0.1:8545, chainId 97 |
| Media (local storage) | `.data/media/**`, served at `/media/**` |

Checks: `pnpm typecheck`, `pnpm lint`, `pnpm --filter web build`. Other: `pnpm db:down`.

Worker flags: `--no-indexer`, `--no-jobs`, `--reset-indexer` (rewinds the cursor to the
deployment block and rescans; already-processed logs are skipped, so it repairs missed events
without double-counting). For a full rebuild from chain events alone, point a worker at an
empty database: `DATABASE_URL=postgres://…/osp_rebuild pnpm db:push && DATABASE_URL=… pnpm worker --no-jobs`.
Off-chain data (generations, X links, mission metadata, manual metrics) lives only in the
database and is not rebuilt.

**Dev wallet.** With `VITE_DEV_WALLET=1` the Connect dialog offers "Dev wallet (anvil #1)",
which signs locally with the public anvil test account #1
(`0x70997970C51812dc3A010C7d01b50e0d17dc79C8`), so the whole app works in a browser without
an extension. Add it to `ADMIN_ADDRESSES` to reach `/admin`. Account #0 is the deployer and is
not used by the browser. Never enable this on a public deployment.

## Testnet mode

`VITE_CHAIN_ENV=local` (default) uses the anvil fork and the `local` deployment;
`VITE_CHAIN_ENV=testnet` uses BSC testnet (`https://bsc-testnet-rpc.publicnode.com`) and the
`testnet` deployment in `web/src/contracts/generated/addresses.ts` (both chainId 97). Override
the RPC with `VITE_RPC_URL` (client) / `RPC_URL` (server). On testnet:

- set `VITE_DEV_WALLET=` (empty) and use a browser wallet on BSC testnet;
- `DEPLOYER_PRIVATE_KEY` is the platform attester and the `PlatformXVerifier` signer (it must
  hold tBNB for settlement, tax dispatch and X proofs);
- the indexer waits 2 confirmations by default (`INDEXER_CONFIRMATIONS`) and starts from the
  deployment block on a fresh database (`INDEXER_START_BLOCK` overrides);
- the X dev stub is refused, so X linking and joins need the real X API (below).

Deploy contracts with `contracts/script/Deploy.s.sol` and regenerate the bindings with
`node contracts/script/export-abi.mjs` (see `contracts/README.md`).

## Integrations

**OpenRouter** (studio). `OPENROUTER_API_KEY`. Without a key, or with
`GENERATION_PROVIDER=mock`, a free mock provider renders labelled placeholders (dev builds also
show a "Mock provider" switch in the studio). Mock outputs are hidden from public surfaces
(gallery, home strip) unless local dev has nothing else, in which case they carry a "mock"
badge. Videos submit to `heygen/heygen-video-1` with the still's signed storage URL as the
first frame; if HeyGen rejects the submit the generation fails and is refunded, unless
`VIDEO_FALLBACK=1` (falls back to Seedance at about 3x the provider cost and logs a `WARN … video
FALLBACK` line in the worker).

**X** (missions). `X_BEARER_TOKEN` (app-only, read) for reading posts and metrics, polled every
`X_METRICS_POLL_MINUTES` (default 15). Account linking is "Sign in with X" only (OAuth 2.0 PKCE, needs `X_CLIENT_ID` +
`X_CLIENT_SECRET`, callback `<origin>/api/x/callback`); the dev stub alone also offers linking a
test account by posting a code. Locally, `X_PROVIDER=stub` forces a dev stub that accepts made-up
post URLs and invents plausible metrics (re-read live from `.env`, no restart needed; refused
outside the local chain). Admins can always enter metrics manually in `/admin`.

The X entry in the account menu (header) shows the linked handle or "Link X account".

---

## For contributors

### Conventions

**Contracts.** Import ABIs and addresses from `@/contracts` (re-exports the generated files).
The active deployment is `deployment` from `@/lib/chain` (`null` until deployed; render a
"not deployed" state) or `requireDeployment()` in actions. Chain: `appChain`, `APP_CHAIN_ID`
(97), `CHAIN_ENV`, `explorerTxUrl/AddressUrl/TokenUrl`.

**Server functions.** `createServerFn({ method }).validator(zodSchema).handler(...)` in your
`functions.ts`; put heavy server-only helpers in `*.server.ts` files next to it. Protected:
`.middleware([authMiddleware])` (gives `context.user`) or `await requireUser()`; admins:
`adminMiddleware` / `requireAdmin()` (all from `@/server/middleware`, `@/server/auth`).
`isAdmin(address)` reads `ADMIN_ADDRESSES`. Throw `httpError(status, msg)` for user errors.
Export `queryOptions` next to each fn with a key prefixed by your feature
(`["characters", ...]`, `["studio", ...]`, `["missions", ...]`); prefetch in route loaders via
`context.queryClient.ensureQueryData(...)`.

**Session (client).** `useSession()` → `{ user, isSignedIn, isLoading }`
(`user: { address, xHandle, isAdmin } | null`), `sessionQueryOptions`, `<SignInGate>` (optionally
`requireAdmin`), `<WalletButton />`.

**Amounts.** 18-decimal integers everywhere. DB: `uint256()` / `int256()` columns from
`@/db/columns` (numeric(78,0) ↔ `bigint`, default with `.default(ZERO)`). Over the wire
(server fn results, JSON, URLs): decimal strings: `toWire(bigint)`, `fromWire(string)`,
`zAmount` (zod string → bigint). Display: `formatAmount(v, { symbol })` or `<TokenAmount />`;
input: `parseAmount("1.5")`. Addresses in DB: `address()` columns (stored lowercase); compare
with `normAddress()`.

**Writes on-chain.** `const tx = useTx(); await tx.send({ address, abi, functionName, args },
{ pending, success, errors: { CustomError: "copy" }, onSuccess })` (simulate → write → receipt
→ toast, revert decoding, switches chain), or `<TxButton tx={() => params}>`. Errors:
`decodeTxError(err)`.

**Server-side chain.** `getPublicClient()` and `getPlatformWalletClient()` /
`getPlatformAccount()` (DEPLOYER_PRIVATE_KEY, platform/attester signer) from `@/server/chain`.

**Storage.** `storage().put(key, bytes, contentType) → public URL` from `@/lib/storage`
(server-only; local disk under `.data/media`, served at `/media/*`; swap the driver for S3/R2
in that file). Use unique keys, e.g. `generations/<uuid>.png`.

**Jobs.** In your job file: `export const jobs = [defineJob<Payload>({ name: "studio.generate",
handler: async (job, ctx) => {...}, queue: { retryLimit }, work: { localConcurrency },
schedule: { cron } })]`. Enqueue from the web with `sendJob(name, data, options)` from
`@/server/jobs`, from handlers with `ctx.send`. Handlers must be idempotent.

**Indexer.** Export `handler = defineHandler({ name, sources, handle })` from your handler file.
`sources`: `defineSource({ name, abi, addresses: [...] | (({ db }) => Address[]), events? })`;
dynamic resolvers (launchers, vaults, pairs) are re-evaluated every range and newly found
addresses are re-scanned for the same range. `handle(log, ctx)` runs in a DB transaction
(`ctx.db`) together with the idempotency row (unique per tx hash + log index + handler); narrow
with `isEvent(log, abi, "EventName")` for typed `log.args`. Throwing retries the same log. Full
contract at the top of `web/src/worker/indexer/types.ts`. Start block: cursor →
`INDEXER_START_BLOCK` → `deployment.deployBlock` → head.

**Database.** Change only your schema file, then `pnpm db:push`. Feature tables reference
characters by `launcher` address. Import as `import { db, schema } from "@/db/client"`.

### UI conventions

The look is calm and minimal, like a developer product: light by default (dark supported),
near-white background, hairline borders, no shadows, small radii (`--radius: 0.5rem`), one
indigo accent (`primary`) used sparingly for primary actions, links and focus. Artwork is the
color; chrome stays neutral. It comes from tokens in `web/src/styles.css` and the primitives
below, so build pages from them rather than styling per page.

- Typography: Geist, medium weights (`font-medium`, not bold), `tracking-tight` headings,
  modest sizes. **Mono (`font-mono`) for addresses, tickers, amounts, ids and codes.**
- Colors: semantic tokens only (`bg-card`, `border`, `text-muted-foreground`, `text-primary`,
  `text-success` / `text-destructive` for deltas). No raw palette colors, no gradients on chrome.
- Hover = background tint (`hover:bg-muted/60`), never lift or shadow.
- Prefer lists to tiles for data: `<ListRows><ListRow thumb title mono badge description
  metrics /></ListRows>` (directory rows with right-aligned mono metrics). Compact `Table` for
  tabular data. Use `MediaCard` / `MediaThumb` for artwork grids and thumbnails (generative
  `PlaceholderArt` fallback from a seed).
- Badges are small pills: `variant="muted" | "accent" | "success" | "warning" | "outline"`,
  `"overlay"` on top of artwork. Progress bars are thin (`Progress`, h-1).
- Layout: `PageContainer` (max-w-6xl, `size="narrow" | "wide"`), `SectionHeader` (`as="h1"`
  for page titles), `StatTile` (quiet figure; `variant="card"` for dashboards), `EmptyState`,
  `AddressDisplay` (truncate + copy + explorer), `TokenAmount`, `Countdown` / `useCountdown`,
  `TxButton`. Buttons: default size for most actions, `size="xl"` only for a page's main CTA.
- SSR-safe output: anything that depends on the clock, the viewer's timezone or the connected
  wallet must render the same on the server and in the first client render. Use `<TimeAgo>` /
  `<LocalTime>` (`components/shared/time.tsx`), `useNow()` / `useHydrated()`
  (`hooks/use-hydrated.ts`) and `useWalletAccount()` (`hooks/use-wallet-account.ts`) instead of
  `Date.now()`, `toLocaleString()` or wagmi's `useAccount()` in render.
- Responsive down to 375px with no horizontal scroll; hide secondary metrics with
  `hideOnMobile` on `ListRow` metrics.
- shadcn rules: compose `Card*`, `Field*`/`FieldGroup` for forms, `toast` from `sonner`,
  icons in buttons with `data-icon`, `gap-*` not `space-*`.
