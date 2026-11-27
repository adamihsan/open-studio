/**
 * Fills the studio galleries of the launched testnet characters through the app's own studio
 * flow (server functions over HTTP, signed in with SIWE as the seed wallets).
 *
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts status         # eligibility + allowances
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts holders        # backers buy >= 100k MOCHI
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts direction      # creators set drop direction
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts run [--only k1,k2] [--limit n]
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts verify         # gallery fn + media status
 *
 * Videos (image-to-video from the default variant; add --prod to target production, where
 * server-fn ids are build hashes and the DB is read over SSH):
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts video-status --prod   # what each wallet can afford
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts videos --prod [--only k1,k2] [--limit n]
 *   cd web && pnpm exec tsx scripts/seed-gallery.ts video-verify --prod   # gallery fn + media checks
 *
 * Idempotent: every job has a key; the generation id is kept under `gallery` in
 * <root>/.seed-testnet-state.json and a finished (or failed) job is never resubmitted.
 * Jobs are serial per character (allowances are per user per character) and parallel across
 * characters. OpenRouter spend is read from the generations' provider costs in Postgres and
 * capped at MAX_OPENROUTER_USD. Keys are never printed.
 */
import { createRequire } from "node:module"
import { execFileSync } from "node:child_process"
import { createHash } from "node:crypto"
import { existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createPublicClient,
  createWalletClient,
  formatEther,
  formatUnits,
  http,
  parseAbi,
  parseEther,
  parseUnits,
  type Address,
  type Hex,
} from "viem"
import { privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import { bscTestnet } from "viem/chains"
import { createSiweMessage } from "viem/siwe"
import { erc20Abi, uniswapV2RouterAbi } from "../src/contracts/generated/abis"
import { flapAddresses } from "../src/contracts/generated/addresses"

// ------------------------------------------------------------------ config

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "../..")
const WALLETS_FILE = path.join(ROOT, ".seed-wallets.json")
const STATE_FILE = path.join(ROOT, ".seed-testnet-state.json")
/** App origin. `--prod` (or SEED_APP_URL) targets production; default is the local dev server. */
const PROD_URL = "https://168-144-101-166.sslip.io"
const APP = (process.argv.includes("--prod") ? PROD_URL : (process.env.SEED_APP_URL ?? "http://localhost:3210")).replace(/\/$/, "")
/** A production build (not the dev server): server-fn ids are hashes, the DB is on the VPS. */
const REMOTE = !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(APP)
const SEED_SSH = process.env.SEED_SSH ?? "root@168.144.101.166"
const RPC = process.env.SEED_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com"
const CHAIN_ID = 97
const STUDIO_FNS = "/src/features/studio/functions.ts"

/** OpenRouter spend cap for this script's generations (USD). */
const MAX_OPENROUTER_USD = 2.6
/** Worst-case reservation per job (detailed image / drop), used to stay under the cap. */
const RESERVE_USD = { consistent: 0.08, fast: 0.055, drop: 0.065 } as const
/** tBNB this script may move from the deployer to seed wallets (across runs). */
const MAX_TOPUP = parseEther("0.03")
const MIN_GAS_BALANCE = parseEther("0.0006")
const TOPUP_AMOUNT = parseEther("0.0015")

/** Holder threshold of the studio (whole tokens) and how many to hold for headroom. */
const HOLDER_MIN = parseUnits("100000", 18)
const HOLDER_TARGET = parseUnits("112000", 18)
const MAX_USD_PER_HOLDER_BUY = parseUnits("2000", 18)
const FORBIDDEN = "0x3cacfdc1feabceefc8dce11d0148ddf22ff3edf5"

const STYLE =
  "Rendered as a cute chibi 3D vinyl collectible toy in a small handcrafted miniature diorama: soft matte vinyl and felt textures, rounded shapes, warm gentle lighting, soft pastel colours, shallow depth of field. Same character design as the reference. No text, no letters, no writing on signs, no logos, no watermark."

interface Char {
  key: string
  symbol: string
  launcher: Address
  /** Reference variant ids used for user prompts. */
  variants: Array<number>
  /** Index into creators (null: creator is not a seed wallet, no creator jobs). */
  creator: number | null
  world: string
}

const CHARS: Array<Char> = [
  {
    key: "mochi",
    symbol: "MOCHI",
    launcher: "0x637f335c0e5b73cf91ed707690f9953f62fc8186",
    variants: [1],
    creator: null,
    world: "",
  },
  {
    key: "pebble",
    symbol: "PEBL",
    launcher: "0xf9bfbf3671592b1a53494e4a989653a7e4fff99c",
    variants: [4],
    creator: 0,
    world:
      "Pebble's world: the old bakery and its sign, moonlit cobbled lanes, rooftops, gardens, guiding lost little creatures home with her paper lantern, sharing crumbs, quiet talks with the moon",
  },
  {
    key: "brisket",
    symbol: "BRSK",
    launcher: "0x867807251df565d72af96b786b086f1a962f117b",
    variants: [5],
    creator: 1,
    world:
      "Brisket's world: his crossing on Wicket Lane, escorting ducks and ducklings, school mornings, naps, biscuits hidden in his cap, birthdays, all seasons and weather. His crossing paddle is plain with no lettering",
  },
  {
    key: "lumo",
    symbol: "LUMO",
    launcher: "0x5832d054ffc1691d3697baec69475d51f7f89cb4",
    variants: [6],
    creator: 2,
    world:
      "Lumo's world: her lending library at the bottom of the ocean, coral bookshelves, reading by the light of her lure, deep-sea visitors with questions, overdue books, kelp forests, shipwrecks, bioluminescent creatures",
  },
]

const directionFor = (c: Char, name: string) =>
  `Visual style for every drop: ${name} always appears as the cute chibi 3D vinyl-toy figure from the reference image (same face, colours and outfit), staged in a small handcrafted miniature diorama. Soft matte vinyl and felt textures, rounded shapes, warm gentle lighting, soft pastel palette, shallow depth of field, cozy and cute. Vary the setting, time of day and aspect ratio. ${c.world}. Never include text, letters, writing on signs, logos or watermarks in the image.`

type Wallet = `c${number}` | `b${number}`
type Job =
  | {
      key: string
      char: string
      type: "prompt"
      wallet: Wallet
      tier: "consistent" | "fast"
      aspectRatio: "1:1" | "4:5" | "16:9" | "9:16" | "4:3" | "3:4"
      prompt: string
    }
  | { key: string; char: string; type: "drop"; wallet: Wallet }

const p = (
  key: string,
  char: string,
  wallet: Wallet,
  tier: "consistent" | "fast",
  aspectRatio: "1:1" | "4:5" | "16:9" | "9:16" | "4:3" | "3:4",
  scene: string
): Job => ({ key, char, type: "prompt", wallet, tier, aspectRatio, prompt: `${scene} ${STYLE}` })
const d = (key: string, char: string, wallet: Wallet): Job => ({ key, char, type: "drop", wallet })

const JOBS: Array<Job> = [
  // PEBL: creator prompts (Detailed), manual drops, one backer prompt
  p("pebble-1", "pebble", "c0", "consistent", "4:5", "Pebble perched on the edge of an old wooden bakery sign at dusk, hugging her glowing paper lantern and looking up at a big friendly full moon, tiny rooftops and chimneys below."),
  p("pebble-2", "pebble", "c0", "consistent", "16:9", "Pebble walking a tiny lost ladybug home along a cobblestone lane at night, her paper lantern lighting the way, warm pools of light on the stones, sleepy cottages."),
  p("pebble-3", "pebble", "c0", "consistent", "1:1", "Pebble sharing bread crumbs from her pocket with a small round sparrow on a bakery windowsill at sunrise, flour dust sparkling in the warm morning light."),
  p("pebble-4", "pebble", "c0", "consistent", "4:3", "Pebble curled up asleep in a teacup on a bakery shelf between fresh buns and croissants, her lantern glowing softly beside her, cozy late-night glow."),
  p("pebble-5", "pebble", "c0", "consistent", "9:16", "Pebble under a mushroom umbrella in a gentle spring drizzle, lantern glowing, fireflies around her, misty blue-hour garden with clover and daisies."),
  d("pebble-drop-1", "pebble", "c0"),
  d("pebble-drop-2", "pebble", "c0"),
  p("pebble-b3", "pebble", "b3", "consistent", "3:4", "Pebble having a quiet rooftop picnic under the stars, a tiny loaf of bread and her lantern beside her, the crescent moon reflected in a rain puddle."),
  // BRSK
  p("brisket-1", "brisket", "c1", "consistent", "16:9", "Sergeant Brisket proudly escorting a line of fluffy yellow ducklings across a little striped crossing on a sunny morning street, holding up a plain round red paddle with no lettering."),
  p("brisket-2", "brisket", "c1", "consistent", "4:3", "Sergeant Brisket napping in a striped deck chair beside his crossing on a warm afternoon, cap tipped over his eyes, a small duck dozing on his round belly."),
  p("brisket-3", "brisket", "c1", "consistent", "4:5", "Sergeant Brisket lifting his cap to reveal a hidden stash of biscuits and sharing one with a tiny puppy, autumn leaves drifting down, golden hour."),
  p("brisket-4", "brisket", "c1", "consistent", "9:16", "Sergeant Brisket on duty in the rain under a big yellow umbrella, whistle in his mouth, puddle reflections, ducklings in tiny raincoats waddling behind him, cozy grey morning."),
  p("brisket-5", "brisket", "c1", "consistent", "1:1", "Sergeant Brisket at a little birthday party in a school playground, holding a cupcake with one candle, pastel balloons and bunting, bright cheerful day."),
  d("brisket-drop-1", "brisket", "c1"),
  d("brisket-drop-2", "brisket", "c1"),
  p("brisket-b4", "brisket", "b4", "consistent", "3:4", "Sergeant Brisket resting on a park bench at sunset, nibbling a biscuit, a duck sitting beside him, warm orange sky over a tiny town."),
  // LUMO
  p("lumo-1", "lumo", "c2", "consistent", "4:5", "Lumo shelving books in a cozy underwater library carved into pastel coral, her lure lamp lighting the shelves, little bubbles drifting up."),
  p("lumo-2", "lumo", "c2", "consistent", "16:9", "Lumo reading a bedtime story to tiny seahorses and a baby octopus by the warm light of her lure, deep-sea night, soft teal and peach glow."),
  p("lumo-3", "lumo", "c2", "consistent", "1:1", "Lumo peering over her round spectacles at a sheepish little crab returning an overdue book at the library desk, a long knowing pause, warm lamp light."),
  p("lumo-4", "lumo", "c2", "consistent", "9:16", "Lumo floating above a small sunken shipwreck carrying a stack of books, gentle shafts of light from far above, glowing jellyfish around her."),
  p("lumo-5", "lumo", "c2", "consistent", "4:3", "Lumo sipping a tiny cup of tea in a reading nook inside a giant open clam shell, a book open on her lap, cozy glow of her lure."),
  d("lumo-drop-1", "lumo", "c2"),
  d("lumo-drop-2", "lumo", "c2"),
  p("lumo-b3", "lumo", "b3", "consistent", "3:4", "Lumo welcoming visitors at the arched door of her library in a swaying kelp forest, her lure lighting a little path of glowing pebbles."),
  // MOCHI: seed backers as holders (>= 100,000 MOCHI)
  p("mochi-b0-1", "mochi", "b0", "consistent", "4:5", "Mochi at her little rooftop mochi stand at night, arranging fresh round mochi on a wooden tray, her paper lantern glowing, soft city-light bokeh below."),
  p("mochi-b0-2", "mochi", "b0", "fast", "9:16", "Mochi sitting on a rooftop ledge gazing at a big crescent moon, paper lantern in her paw, potted plants and fairy lights around her, deep blue night."),
  p("mochi-b1-1", "mochi", "b1", "consistent", "16:9", "Mochi riding a tiny pastel tuk-tuk through a lantern-lit night market street with a mischievous grin, steam rising from little food stalls."),
  p("mochi-b1-2", "mochi", "b1", "fast", "1:1", "Mochi napping in a basket of soft round mochi at dawn, pink sunrise over the rooftops, her lantern dimmed beside her."),
  p("mochi-b2-1", "mochi", "b2", "consistent", "4:3", "Mochi sneaking a taste of mango sticky rice at a small rooftop table on a rainy evening, a little umbrella and her lantern beside her, warm glow."),
]

// ------------------------------------------------------------------ videos

/** OpenRouter spend cap for the video jobs (USD, provider-reported), separate from the images. */
const MAX_VIDEO_OPENROUTER_USD = 2.0
/** Worst-case provider cost of one video (Detailed still + 5 s HeyGen at 480p, with headroom). */
const VIDEO_RESERVE_USD = 0.2

const VSTYLE =
  "Cute chibi 3D vinyl collectible toy in a small handcrafted felt miniature diorama: soft matte vinyl and felt textures, rounded shapes, warm gentle lighting, soft pastel colours. Same character design as the reference. Gentle, slow motion; steady camera. No text, no letters, no writing, no logos, no watermark."

interface VideoJob {
  key: string
  char: string
  wallet: Wallet
  tier: "consistent" | "fast"
  aspectRatio: "1:1" | "16:9" | "9:16" | "4:3" | "3:4"
  prompt: string
}
const v = (
  key: string,
  char: string,
  wallet: Wallet,
  tier: VideoJob["tier"],
  aspectRatio: VideoJob["aspectRatio"],
  scene: string
): VideoJob => ({ key, char, wallet, tier, aspectRatio, prompt: `${scene} ${VSTYLE}` })

/**
 * Image-to-video jobs (still from the default variant, then 5 s at 480p). A video costs the
 * still + $0.10, so a backer's daily allowance must cover it; creators get two per day.
 */
const VIDEO_JOBS: Array<VideoJob> = [
  v("pebble-v1", "pebble", "c0", "consistent", "3:4", "Pebble the little dusty-grey moth standing on a moonlit cobblestone lane, gently swinging her glowing paper lantern so its warm light sways across the stones, her wings fluttering softly."),
  v("pebble-v2", "pebble", "c0", "fast", "16:9", "Pebble sitting on the edge of an old wooden bakery sign at night, shyly waving at a big friendly full moon, her paper lantern glowing beside her, a few fireflies drifting by."),
  v("brisket-v1", "brisket", "c1", "consistent", "16:9", "Sergeant Brisket the old bulldog crossing guard proudly raising a plain round red paddle with no lettering while three fluffy yellow ducklings waddle across a little striped crossing on a sunny morning."),
  v("brisket-v2", "brisket", "c1", "fast", "3:4", "Sergeant Brisket dozing in a striped deck chair beside his crossing, his round belly slowly rising and falling, cap tipped over his eyes, a few autumn leaves drifting down."),
  v("lumo-v1", "lumo", "c2", "consistent", "3:4", "Lumo the anglerfish librarian gently bobbing in front of her pastel coral bookshelves, the light on her lure softly pulsing as tiny bubbles rise past the books."),
  v("lumo-v2", "lumo", "c2", "fast", "16:9", "Lumo slowly turning the page of a big open book in her deep-sea library while tiny seahorses sway around her in the warm glow of her lure."),
  v("mochi-v1", "mochi", "b0", "fast", "3:4", "Mochi the little white moon rabbit hopping happily behind her rooftop mochi stand at night, her paper lantern gently swaying, soft city-light bokeh below."),
  v("mochi-v2", "mochi", "b1", "fast", "16:9", "Mochi sitting on a rooftop ledge at night, waving her paw at a big crescent moon, her tiny blue scarf fluttering in a light breeze, fairy lights twinkling."),
]

// ------------------------------------------------------------------ state + wallets

interface GalleryState {
  jobs: Record<string, { id: string; shareCode: string; status: string; error?: string }>
  topupWei: string
  holderBuys: Record<string, string>
  directions: Record<string, boolean>
}
type SeedState = Record<string, unknown> & { gallery?: GalleryState }

function readState(): SeedState {
  return existsSync(STATE_FILE) ? (JSON.parse(readFileSync(STATE_FILE, "utf8")) as SeedState) : {}
}
function gallery(): GalleryState {
  const s = readState()
  return s.gallery ?? { jobs: {}, topupWei: "0", holderBuys: {}, directions: {} }
}
/** Read-modify-write of the shared state file (keeps the seed script's keys). */
function updateGallery(fn: (g: GalleryState) => void) {
  const s = readState()
  const g = s.gallery ?? { jobs: {}, topupWei: "0", holderBuys: {}, directions: {} }
  fn(g)
  s.gallery = g
  writeFileSync(STATE_FILE, JSON.stringify(s, null, 2) + "\n")
}

interface Wallets {
  creators: Array<{ address: Address; privateKey: Hex }>
  backers: Array<{ address: Address; privateKey: Hex }>
}
const W = JSON.parse(readFileSync(WALLETS_FILE, "utf8")) as Wallets
function account(w: Wallet): PrivateKeyAccount {
  const i = Number(w.slice(1))
  const e = w.startsWith("c") ? W.creators[i] : W.backers[i]
  const a = privateKeyToAccount(e.privateKey)
  if (a.address.toLowerCase() === FORBIDDEN) throw new Error("refusing to use the user's wallet")
  return a
}

// ------------------------------------------------------------------ utils

function log(...a: Array<unknown>) {
  console.log(new Date().toISOString().slice(11, 19), ...a)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const usdStr = (wire: string | null | undefined) => Number(formatUnits(BigInt(wire ?? "0"), 18)).toFixed(4)

function psql(sql: string) {
  // Against production, read the database on the VPS over SSH (read-only queries only).
  if (REMOTE)
    return execFileSync("ssh", ["-o", "BatchMode=yes", SEED_SSH, "sudo -u postgres psql -d osp_testnet -At -v ON_ERROR_STOP=1"], {
      encoding: "utf8",
      input: sql,
    }).trim()
  return execFileSync("docker", ["exec", "osp-postgres", "psql", "-U", "osp", "-d", "osp_testnet", "-At", "-c", sql], {
    encoding: "utf8",
  }).trim()
}

/** Reported OpenRouter cost (USD) of this script's generations, from providerCosts. */
function spentUsd(keys?: Set<string>): number {
  const ids = Object.entries(gallery().jobs)
    .filter(([k]) => !keys || keys.has(k))
    .map(([, j]) => j.id)
  if (!ids.length) return 0
  const list = ids.map((i) => `'${i.replace(/[^0-9a-f-]/g, "")}'`).join(",")
  const r = psql(
    `select coalesce(sum((c->>'costUsd')::numeric),0) from generations g, jsonb_array_elements(g.provider_costs) c where g.id in (${list})`
  )
  return Number(r)
}

// ------------------------------------------------------------------ chain

const pub = createPublicClient({ chain: bscTestnet, transport: http(RPC, { retryCount: 3 }) })
const walletClient = (a: PrivateKeyAccount) =>
  createWalletClient({ account: a, chain: bscTestnet, transport: http(RPC, { retryCount: 3 }) })
async function gasPrice() {
  const g = await pub.getGasPrice()
  return g > parseUnits("1", 9) ? parseUnits("1", 9) : g
}
async function send(
  a: PrivateKeyAccount,
  r: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] },
  label: string
) {
  const { request } = await pub.simulateContract({ ...(r as object), account: a } as never)
  const hash = await walletClient(a).writeContract({ ...(request as object), gasPrice: await gasPrice() } as never)
  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 })
  if (rc.status !== "success") throw new Error(`${label} reverted (${hash})`)
  log(`  ${label}: ${hash} (gas ${rc.gasUsed})`)
  return rc
}

/** Tops a seed wallet up from the deployer when it runs low (capped at MAX_TOPUP in total). */
async function ensureGas(a: PrivateKeyAccount) {
  const bal = await pub.getBalance({ address: a.address })
  if (bal >= MIN_GAS_BALANCE) return
  const spent = BigInt(gallery().topupWei)
  const gp = await gasPrice()
  const cost = TOPUP_AMOUNT + 21_000n * gp
  if (spent + cost > MAX_TOPUP) throw new Error(`tBNB top-up cap reached (${formatEther(spent)} spent)`)
  process.loadEnvFile(path.join(ROOT, ".env"))
  const key = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined
  if (!key) throw new Error("DEPLOYER_PRIVATE_KEY missing")
  const dep = privateKeyToAccount(key)
  const hash = await walletClient(dep).sendTransaction({ to: a.address, value: TOPUP_AMOUNT, gas: 21_000n, gasPrice: gp })
  const rc = await pub.waitForTransactionReceipt({ hash, timeout: 180_000 })
  if (rc.status !== "success") throw new Error(`top-up reverted ${hash}`)
  updateGallery((g) => {
    g.topupWei = (BigInt(g.topupWei) + TOPUP_AMOUNT + rc.gasUsed * rc.effectiveGasPrice).toString()
  })
  log(`  topped up ${a.address} with ${formatEther(TOPUP_AMOUNT)} tBNB: ${hash}`)
}

// ------------------------------------------------------------------ app HTTP (as seed-testnet.ts)

const req = createRequire(path.join(ROOT, "web/package.json"))
const reqStart = createRequire(req.resolve("@tanstack/react-start/package.json"))
const reqCore = createRequire(reqStart.resolve("@tanstack/start-client-core/package.json"))
const seroval = (await import(reqCore.resolve("seroval"))) as {
  toJSONAsync: (v: unknown) => Promise<unknown>
  fromCrossJSON: (v: unknown, o: { refs: Map<number, unknown> }) => unknown
}

const fnIds = new Map<string, string>()
async function serverFnId(file: string, exportName: string) {
  const k = `${file}#${exportName}`
  if (!fnIds.has(k) && REMOTE) {
    // Production build: id = sha256("<root-relative file>--<export>_createServerFn_handler")
    // (TanStack Start's build-mode function id), checked against the server's fn router.
    const id = createHash("sha256").update(`${file.replace(/^\//, "")}--${exportName}_createServerFn_handler`).digest("hex")
    // An empty body fails deserialization before any handler runs; an unknown id says so.
    const probe = await fetch(`${APP}/_serverFn/${id}`, {
      method: "POST",
      headers: { ...baseHeaders(), "content-type": "application/json" },
      body: "{}",
    })
    const text = await probe.text()
    if (probe.status === 404 || /Server function info not found/i.test(text))
      throw new Error(`${exportName}: id ${id.slice(0, 12)}… is not served by ${APP} (HTTP ${probe.status})`)
    fnIds.set(k, id)
  }
  if (!fnIds.has(k)) {
    const src = await (await fetch(`${APP}${file}`)).text()
    for (const m of src.matchAll(/export const (\w+) = [^\n]*?createClientRpc\("([^"]+)"\)/g))
      fnIds.set(`${file}#${m[1]}`, m[2])
    if (!fnIds.has(k)) throw new Error(`No server fn ${exportName} in ${file}`)
  }
  return fnIds.get(k)!
}

const baseHeaders = (cookie?: string): Record<string, string> => ({
  "x-tsr-serverFn": "true",
  accept: "application/json",
  origin: APP,
  "sec-fetch-site": "same-origin",
  ...(cookie ? { cookie } : {}),
})

class FnError extends Error {
  constructor(
    message: string,
    public status: number
  ) {
    super(message)
  }
}

async function decodeFnResponse(res: Response, label: string) {
  const text = await res.text()
  let value: unknown = text
  if (res.headers.get("x-tss-serialized")) {
    try {
      value = seroval.fromCrossJSON(JSON.parse(text), { refs: new Map() })
    } catch (err) {
      throw new Error(`${label}: could not decode response (${err instanceof Error ? err.message : err}): ${text.slice(0, 200)}`)
    }
  }
  const obj = value as { result?: unknown; error?: unknown } | string
  if (!res.ok || (typeof obj === "object" && obj && "error" in obj && obj.error !== undefined)) {
    const err = typeof obj === "object" && obj ? obj.error : obj
    const msg = err instanceof Error ? err.message : typeof err === "string" ? err : JSON.stringify(err)
    throw new FnError(`${label}: HTTP ${res.status} ${String(msg).slice(0, 300)}`, res.status)
  }
  return typeof obj === "object" && obj && "result" in obj ? obj.result : obj
}

async function callFn<T>(exportName: string, data: unknown, opts: { method?: "GET" | "POST"; cookie?: string } = {}) {
  const id = await serverFnId(STUDIO_FNS, exportName)
  const payload = JSON.stringify(await seroval.toJSONAsync({ data }))
  const method = opts.method ?? "POST"
  const url = method === "GET" ? `${APP}/_serverFn/${id}?${new URLSearchParams({ payload })}` : `${APP}/_serverFn/${id}`
  const res = await fetch(url, {
    method,
    headers: { ...baseHeaders(opts.cookie), ...(method === "POST" ? { "content-type": "application/json" } : {}) },
    body: method === "POST" ? payload : undefined,
  })
  return (await decodeFnResponse(res, exportName)) as T
}

const sessions = new Map<string, string>()
async function signIn(a: PrivateKeyAccount): Promise<string> {
  const cached = sessions.get(a.address)
  if (cached) return cached
  const { nonce } = (await (await fetch(`${APP}/api/auth/nonce`, { headers: { "cache-control": "no-store" } })).json()) as {
    nonce: string
  }
  const u = new URL(APP)
  const message = createSiweMessage({
    domain: u.host,
    address: a.address,
    statement: "Sign in to Open Studio Protocol.",
    uri: u.origin,
    version: "1",
    chainId: CHAIN_ID,
    nonce,
    issuedAt: new Date(),
    expirationTime: new Date(Date.now() + 10 * 60 * 1000),
  })
  const signature = await a.signMessage({ message })
  const res = await fetch(`${APP}/api/auth/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: APP },
    body: JSON.stringify({ message, signature }),
  })
  if (!res.ok) throw new Error(`SIWE verify failed: ${res.status}`)
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("osp_session="))
  if (!cookie) throw new Error("SIWE verify returned no session cookie")
  sessions.set(a.address, cookie)
  return cookie
}

interface StatusDto {
  name: string
  symbol: string
  budget: { onchain: string | null; available: string }
  today: { communityCap: string; communitySpent: string; dropsToday: number; dropsPerDay: number } | null
  me: { role: string | null; tokenBalance: string | null; allowance: string; usedToday: string; remaining: string } | null
  block: string | null
  blockMessage: string | null
  direction: string | null
}
interface GenDto {
  id: string
  shareCode: string
  status: string
  stage: string
  model: string | null
  cost: string
  error: string | null
  outputUrl: string | null
  aspectRatio: string
  prompt: string
}

const charOf = (key: string) => CHARS.find((c) => c.key === key)!
const status = async (c: Char, w: Wallet) =>
  callFn<StatusDto>("getStudioStatusFn", { launcher: c.launcher }, { method: "GET", cookie: await signIn(account(w)) })

// ------------------------------------------------------------------ commands

async function cmdStatus() {
  const pairs = new Set<string>()
  for (const j of JOBS) pairs.add(`${j.char}|${j.wallet}`)
  for (const pair of pairs) {
    const [k, w] = pair.split("|") as [string, Wallet]
    const s = await status(charOf(k), w)
    log(
      `${s.symbol.padEnd(6)} ${w.padEnd(3)} role=${s.me?.role ?? "-"} bal=${s.me?.tokenBalance ? Number(formatUnits(BigInt(s.me.tokenBalance), 18)).toFixed(0) : "-"} allowance=${usdStr(s.me?.allowance)} used=${usdStr(s.me?.usedToday)} remaining=${usdStr(s.me?.remaining)} budget=${usdStr(s.budget.available)} community=${usdStr(s.today?.communitySpent)}/${usdStr(s.today?.communityCap)} drops=${s.today?.dropsToday}/${s.today?.dropsPerDay} block=${s.block ?? "none"}${s.direction !== null ? ` direction=${s.direction ? "set" : "empty"}` : ""}`
    )
  }
  log(`OpenRouter spend of this script so far: $${spentUsd().toFixed(4)}`)
}

const routerExtraAbi = parseAbi([
  "function getAmountsIn(uint256 amountOut, address[] path) view returns (uint256[] amounts)",
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
])
const usdMintAbi = parseAbi(["function mint(address to, uint256 amount)"])

async function cmdHolders() {
  const mochi = charOf("mochi")
  const tokenRow = psql(`select token_address from characters where launcher='${mochi.launcher}'`)
  const token = tokenRow as Address
  const wallets = [...new Set(JOBS.filter((j) => j.char === "mochi").map((j) => j.wallet))]
  for (const w of wallets) {
    const a = account(w)
    const bal = await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a.address] })
    log(`${w} ${a.address}: ${formatUnits(bal, 18)} MOCHI`)
    if (bal >= HOLDER_TARGET) continue
    await ensureGas(a)
    const pathIn: [Address, Address] = [flapAddresses.usd, token]
    // The token takes a 3% tax on buys: ask the router for a bit more than the target.
    const want = ((HOLDER_TARGET - bal) * 100n) / 96n
    const [amountIn] = await pub.readContract({ address: flapAddresses.dexRouter, abi: routerExtraAbi, functionName: "getAmountsIn", args: [want, pathIn] })
    const spend = (amountIn * 101n) / 100n
    if (spend > MAX_USD_PER_HOLDER_BUY) throw new Error(`buying ${formatUnits(want, 18)} MOCHI costs ${formatUnits(spend, 18)} USD, over the per-wallet limit`)
    const usdBal = await pub.readContract({ address: flapAddresses.usd, abi: erc20Abi, functionName: "balanceOf", args: [a.address] })
    if (usdBal < spend) {
      const mint = ((spend - usdBal) / parseUnits("1000", 18) + 1n) * parseUnits("1000", 18)
      await send(a, { address: flapAddresses.usd, abi: usdMintAbi, functionName: "mint", args: [a.address, mint] }, `${w} mint ${formatUnits(mint, 18)} USD`)
    }
    const allowance = await pub.readContract({ address: flapAddresses.usd, abi: erc20Abi, functionName: "allowance", args: [a.address, flapAddresses.dexRouter] })
    if (allowance < spend)
      await send(a, { address: flapAddresses.usd, abi: erc20Abi, functionName: "approve", args: [flapAddresses.dexRouter, spend] }, `${w} approve USD to router`)
    const [, out] = await pub.readContract({ address: flapAddresses.dexRouter, abi: routerExtraAbi, functionName: "getAmountsOut", args: [spend, pathIn] })
    const minOut = (out * 94n) / 100n
    const rc = await send(
      a,
      {
        address: flapAddresses.dexRouter,
        abi: uniswapV2RouterAbi,
        functionName: "swapExactTokensForTokensSupportingFeeOnTransferTokens",
        args: [spend, minOut, pathIn, a.address, BigInt(Math.floor(Date.now() / 1000) + 1200)],
      },
      `${w} buy MOCHI for ${Number(formatUnits(spend, 18)).toFixed(2)} USD`
    )
    updateGallery((g) => {
      g.holderBuys[w] = rc.transactionHash
    })
    const after = await pub.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [a.address] })
    log(`  ${w} now holds ${formatUnits(after, 18)} MOCHI${after < HOLDER_MIN ? " (BELOW 100k)" : ""}`)
  }
  for (const w of wallets) {
    const s = await status(mochi, w)
    log(`MOCHI ${w}: role=${s.me?.role ?? "none"} remaining=${usdStr(s.me?.remaining)} block=${s.block ?? "none"}`)
  }
}

async function cmdDirection() {
  for (const c of CHARS) {
    if (c.creator === null) continue
    const w: Wallet = `c${c.creator}`
    const s = await status(c, w)
    const direction = directionFor(c, s.name)
    if (direction.length > 1000) throw new Error(`${c.key} direction too long (${direction.length})`)
    if (s.direction === direction) {
      log(`${c.symbol}: direction already set`)
      continue
    }
    await callFn("setStudioDirectionFn", { launcher: c.launcher, direction }, { cookie: await signIn(account(w)) })
    updateGallery((g) => {
      g.directions[c.key] = true
    })
    log(`${c.symbol}: direction set (${direction.length} chars)`)
  }
}

async function waitFor(code: string, label: string, maxMin = 12): Promise<GenDto> {
  const started = Date.now()
  let last = ""
  for (;;) {
    const g = await callFn<GenDto | null>("getGenerationFn", { code }, { method: "GET" }).catch(() => null)
    if (g) {
      if (g.stage !== last) {
        last = g.stage
        log(`  ${label}: ${g.status}/${g.stage}`)
      }
      if (g.status === "succeeded" || g.status === "failed") return g
    }
    if (Date.now() - started > maxMin * 60_000) throw new Error(`${label}: still not finished after ${maxMin} min`)
    await sleep(4000)
  }
}

async function runJob(j: Job) {
  const g0 = gallery().jobs[j.key]
  if (g0 && (g0.status === "succeeded" || g0.status === "failed")) return
  const c = charOf(j.char)
  const a = account(j.wallet)
  const cookie = await signIn(a)
  let gen: GenDto
  if (g0) {
    log(`${j.key}: resuming ${g0.id}`)
    gen = await waitFor(g0.shareCode, j.key)
  } else {
    const reserve = j.type === "drop" ? RESERVE_USD.drop : RESERVE_USD[j.tier]
    const spent = spentUsd()
    // Up to 4 lanes run at once: leave room for the other lanes' reservations.
    if (spent + reserve + 3 * RESERVE_USD.consistent > MAX_OPENROUTER_USD) {
      log(`${j.key}: skipped, OpenRouter cap ($${spent.toFixed(4)} spent of $${MAX_OPENROUTER_USD})`)
      return
    }
    try {
      gen =
        j.type === "drop"
          ? await callFn<GenDto>("runDropNowFn", { launcher: c.launcher, kind: "image" }, { cookie })
          : await callFn<GenDto>(
              "createGenerationFn",
              { launcher: c.launcher, variantIds: c.variants, prompt: j.prompt, kind: "image", aspectRatio: j.aspectRatio, tier: j.tier },
              { cookie }
            )
    } catch (err) {
      log(`${j.key}: REJECTED by the app: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    updateGallery((g) => {
      g.jobs[j.key] = { id: gen.id, shareCode: gen.shareCode, status: gen.status }
    })
    log(`${j.key}: created ${gen.id} (${j.type}${j.type === "prompt" ? ` ${j.tier} ${j.aspectRatio}` : ""}) as ${j.wallet}`)
    gen = await waitFor(gen.shareCode, j.key)
  }
  updateGallery((g) => {
    g.jobs[j.key] = { id: gen.id, shareCode: gen.shareCode, status: gen.status, ...(gen.error ? { error: gen.error } : {}) }
  })
  log(`${j.key}: ${gen.status.toUpperCase()} model=${gen.model} aspect=${gen.aspectRatio} cost=$${usdStr(gen.cost)} ${gen.outputUrl ?? gen.error ?? ""}`)
}

async function cmdRun(only: Array<string> | null, limit: number) {
  const jobs = JOBS.filter((j) => !only || only.includes(j.key) || only.includes(j.char))
  const lanes = new Map<string, Array<Job>>()
  for (const j of jobs) lanes.set(j.char, [...(lanes.get(j.char) ?? []), j])
  let started = 0
  await Promise.all(
    [...lanes.values()].map(async (lane) => {
      for (const j of lane) {
        const done = gallery().jobs[j.key]
        if (!done || done.status === "queued" || done.status === "running") {
          if (started >= limit) return
          started++
        }
        try {
          await runJob(j)
        } catch (err) {
          log(`${j.key}: error ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    })
  )
  log(`OpenRouter spend of this script: $${spentUsd().toFixed(4)} (cap $${MAX_OPENROUTER_USD})`)
}

/** What the gallery tab's client fetches (listCharacterGalleryFn), plus media status codes. */
async function cmdVerify() {
  const mine = new Set(Object.values(gallery().jobs).map((j) => j.id))
  for (const c of CHARS) {
    const page = await callFn<{ items: Array<GenDto>; nextCursor: string | null }>(
      "listCharacterGalleryFn",
      { launcher: c.launcher, kind: "image" },
      { method: "GET" }
    )
    const codes = await Promise.all(
      page.items.map(async (g) => (g.outputUrl ? (await fetch(new URL(g.outputUrl, APP), { method: "HEAD" })).status : 0))
    )
    const ours = page.items.filter((g) => mine.has(g.id)).length
    log(
      `${c.symbol}: gallery lists ${page.items.length} image(s) (${ours} from this script), media HTTP ${[...new Set(codes)].join(",")}, models ${[...new Set(page.items.map((g) => g.model))].join(", ")}`
    )
  }
}

// ------------------------------------------------------------------ video commands

const videoKeys = () => new Set(VIDEO_JOBS.map((j) => j.key))
const VIDEO_PRICE = { consistent: 0.18, fast: 0.135 } as const

/** What each video wallet can still afford today (allowance, community cap, budget). */
async function cmdVideoStatus() {
  const pairs = new Map<string, Array<VideoJob>>()
  for (const j of VIDEO_JOBS) pairs.set(`${j.char}|${j.wallet}`, [...(pairs.get(`${j.char}|${j.wallet}`) ?? []), j])
  for (const [pair, jobs] of pairs) {
    const [k, w] = pair.split("|") as [string, Wallet]
    const s = await status(charOf(k), w)
    const remaining = Number(formatUnits(BigInt(s.me?.remaining ?? "0"), 18))
    const left = jobs.filter((j) => !["succeeded", "failed"].includes(gallery().jobs[j.key]?.status ?? ""))
    const need = left.reduce((a, j) => a + VIDEO_PRICE[j.tier], 0)
    log(
      `${s.symbol.padEnd(6)} ${w.padEnd(3)} role=${s.me?.role ?? "-"} remaining=$${remaining.toFixed(4)} community=${usdStr(s.today?.communitySpent)}/${usdStr(s.today?.communityCap)} budget=${usdStr(s.budget.available)} block=${s.block ?? "none"} | ${left.length} video(s) left need $${need.toFixed(3)} -> ${remaining + 1e-9 >= need ? "OK" : `fits ${Math.floor((remaining + 1e-9) / VIDEO_PRICE.fast)}`}`
    )
  }
  log(`OpenRouter spend of the video jobs so far: $${spentUsd(videoKeys()).toFixed(4)} (cap $${MAX_VIDEO_OPENROUTER_USD})`)
}

async function runVideoJob(j: VideoJob) {
  const g0 = gallery().jobs[j.key]
  if (g0 && (g0.status === "succeeded" || g0.status === "failed")) return
  const c = charOf(j.char)
  const cookie = await signIn(account(j.wallet))
  let gen: GenDto
  if (g0) {
    log(`${j.key}: resuming ${g0.id}`)
    gen = await waitFor(g0.shareCode, j.key, 30)
  } else {
    const spent = spentUsd(videoKeys())
    // Up to 4 lanes run at once: leave room for the other lanes' reservations.
    if (spent + 4 * VIDEO_RESERVE_USD > MAX_VIDEO_OPENROUTER_USD) {
      log(`${j.key}: skipped, video OpenRouter cap ($${spent.toFixed(4)} spent of $${MAX_VIDEO_OPENROUTER_USD})`)
      return
    }
    try {
      gen = await callFn<GenDto>(
        "createGenerationFn",
        { launcher: c.launcher, variantIds: c.variants, prompt: j.prompt, kind: "video", aspectRatio: j.aspectRatio, tier: j.tier },
        { cookie }
      )
    } catch (err) {
      log(`${j.key}: REJECTED by the app: ${err instanceof Error ? err.message : String(err)}`)
      return
    }
    updateGallery((g) => {
      g.jobs[j.key] = { id: gen.id, shareCode: gen.shareCode, status: gen.status }
    })
    log(`${j.key}: created ${gen.id} (video ${j.tier} ${j.aspectRatio}) as ${j.wallet}`)
    gen = await waitFor(gen.shareCode, j.key, 30)
  }
  updateGallery((g) => {
    g.jobs[j.key] = { id: gen.id, shareCode: gen.shareCode, status: gen.status, ...(gen.error ? { error: gen.error } : {}) }
  })
  log(`${j.key}: ${gen.status.toUpperCase()} model=${gen.model} aspect=${gen.aspectRatio} cost=$${usdStr(gen.cost)} ${gen.outputUrl ?? gen.error ?? ""}`)
}

/** Runs the video jobs: serial per character, parallel across characters. */
async function cmdVideos(only: Array<string> | null, limit: number) {
  const jobs = VIDEO_JOBS.filter((j) => !only || only.includes(j.key) || only.includes(j.char))
  const lanes = new Map<string, Array<VideoJob>>()
  for (const j of jobs) lanes.set(j.char, [...(lanes.get(j.char) ?? []), j])
  let started = 0
  await Promise.all(
    [...lanes.values()].map(async (lane) => {
      for (const j of lane) {
        const done = gallery().jobs[j.key]
        if (!done || done.status === "queued" || done.status === "running") {
          if (started >= limit) return
          started++
        }
        try {
          await runVideoJob(j)
        } catch (err) {
          log(`${j.key}: error ${err instanceof Error ? err.message : String(err)}`)
        }
      }
    })
  )
  log(`OpenRouter spend of the video jobs: $${spentUsd(videoKeys()).toFixed(4)} (cap $${MAX_VIDEO_OPENROUTER_USD})`)
}

/** Videos in what the gallery tab fetches, plus each file's HTTP status and content type. */
async function cmdVideoVerify() {
  const mine = new Map(Object.entries(gallery().jobs).filter(([k]) => videoKeys().has(k)).map(([k, j]) => [j.id, k]))
  for (const c of CHARS) {
    const page = await callFn<{ items: Array<GenDto & { kind?: string }>; nextCursor: string | null }>(
      "listCharacterGalleryFn",
      { launcher: c.launcher, kind: "video" },
      { method: "GET" }
    )
    log(`${c.symbol}: gallery lists ${page.items.length} video(s)`)
    for (const g of page.items) {
      const res = g.outputUrl ? await fetch(new URL(g.outputUrl, APP), { method: "HEAD" }) : null
      log(
        `  ${mine.get(g.id) ?? "(other)"} ${g.id} ${g.status} model=${g.model} cost=$${usdStr(g.cost)} ${g.outputUrl ? new URL(g.outputUrl, APP).href : "-"} HTTP ${res?.status ?? "-"} ${res?.headers.get("content-type") ?? ""} ${res?.headers.get("content-length") ?? ""}B`
      )
    }
  }
  log(`OpenRouter spend of the video jobs: $${spentUsd(videoKeys()).toFixed(4)} (cap $${MAX_VIDEO_OPENROUTER_USD})`)
}

async function main() {
  const chainId = await pub.getChainId()
  if (chainId !== CHAIN_ID) throw new Error(`RPC is on chain ${chainId}, expected ${CHAIN_ID}`)
  const [cmd = "status", ...rest] = process.argv.slice(2)
  const arg = (name: string) => {
    const i = rest.indexOf(name)
    return i >= 0 ? rest[i + 1] : undefined
  }
  if (cmd === "status") await cmdStatus()
  else if (cmd === "holders") await cmdHolders()
  else if (cmd === "direction") await cmdDirection()
  else if (cmd === "verify") await cmdVerify()
  else if (cmd === "run") await cmdRun(arg("--only")?.split(",") ?? null, Number(arg("--limit") ?? Infinity))
  else if (cmd === "video-status") await cmdVideoStatus()
  else if (cmd === "videos") await cmdVideos(arg("--only")?.split(",") ?? null, Number(arg("--limit") ?? Infinity))
  else if (cmd === "video-verify") await cmdVideoVerify()
  else throw new Error(`unknown command ${cmd}`)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err)
  process.exit(1)
})
