/**
 * Seeds the BSC testnet instance with demo characters, through the app's real paths.
 *
 *   cd web && pnpm exec tsx scripts/seed-testnet.ts            # run / resume
 *   cd web && pnpm exec tsx scripts/seed-testnet.ts --dry-run  # plan only, sends nothing
 *
 * What it does (idempotent, resumable: every step re-reads chain / app state first):
 *  1. Creates throwaway wallets (6 creators, 5 backers) in <root>/.seed-wallets.json (mode 600).
 *  2. Tops them up with tBNB from the deployer (DEPLOYER_PRIVATE_KEY in <root>/.env) in one
 *     serial batch with explicit nonces, capped at MAX_DEPLOYER_SPEND in total across runs.
 *  3. Per character, as its creator wallet: SIWE sign-in over HTTP (/api/auth/nonce + verify),
 *     an AI reference image (OpenRouter /images, capped at MAX_OPENROUTER_USD across runs),
 *     uploadVariantImageFn + prepareLaunchFn + recordLaunchFn over HTTP (the wizard's server
 *     functions), a mined ...7777 salt and Portal.newLauncher (the wizard's transaction).
 *  4. Backers mint their own test USD and pledge (approve + contribute, as the funding panel
 *     does). The pledge that reaches the target launches the token in the same transaction.
 *  5. A few small buys and one sell per launched character on the PancakeSwap V2 router.
 *
 * Progress (tx hashes, image uploads, spend) is kept in <root>/.seed-testnet-state.json.
 * Chain-derived rows are left to the worker's indexer. Keys are never printed.
 */
import { createRequire } from "node:module"
import { randomBytes } from "node:crypto"
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import {
  createPublicClient,
  createWalletClient,
  encodeAbiParameters,
  formatEther,
  formatUnits,
  getAddress,
  http,
  keccak256,
  parseAbi,
  parseEther,
  parseEventLogs,
  parseUnits,
  toHex,
  type Address,
  type Hash,
  type Hex,
} from "viem"
import { generatePrivateKey, privateKeyToAccount, type PrivateKeyAccount } from "viem/accounts"
import { bscTestnet } from "viem/chains"
import { createSiweMessage } from "viem/siwe"
import {
  characterConfigAbiParameters,
  characterLauncherAbi,
  characterLauncherFactoryAbi,
  erc20Abi,
  flapPortalAbi,
  uniswapV2RouterAbi,
} from "../src/contracts/generated/abis"
import {
  flapAddresses,
  isVanityTokenAddress,
  mineLaunchSalt,
  predictTokenAddress,
} from "../src/contracts/generated/addresses"

// ------------------------------------------------------------------ config

const HERE = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(HERE, "../..")
const WALLETS_FILE = path.join(ROOT, ".seed-wallets.json")
const STATE_FILE = path.join(ROOT, ".seed-testnet-state.json")
const IMAGE_CACHE = path.join(ROOT, ".data", "seed-images")
const DEPLOYMENT = JSON.parse(
  readFileSync(path.join(ROOT, "contracts/deployments/testnet.json"), "utf8")
) as { chainId: number; characterLauncherFactory: Address; deployer: Address; quoteToken: Address }

const APP = process.env.SEED_APP_URL ?? "http://localhost:3210"
// Deliberately not RPC_URL from .env (that may point at the local anvil fork).
const RPC = process.env.SEED_RPC_URL ?? "https://bsc-testnet-rpc.publicnode.com"
const DRY = process.argv.includes("--dry-run")

const MAX_DEPLOYER_SPEND = parseEther("0.12")
const CREATOR_FUNDING = parseEther("0.0062") // 0.005 salt fee + ~0.0012 gas
const BACKER_FUNDING = parseEther("0.0035") // gas only (one launch pledge is ~6M gas)
const MAX_OPENROUTER_USD = 0.3
const IMAGE_MODEL = "bytedance-seed/seedream-5-0-flash" // the studio's "consistent" tier
const IMAGE_PRICE_FALLBACK_USD = 0.018
const DEADLINE_DAYS = 14
const TARGET = parseUnits("6000", 18)
const N_CREATORS = 6
const N_BACKERS = 5

const usdAbi = parseAbi(["function mint(address to, uint256 amount)"])

// ------------------------------------------------------------------ characters

type Licence = "fan-noncommercial" | "holder-commercial" | "reserved"
interface CharacterSpec {
  key: string
  creator: number
  name: string
  symbol: string
  description: string
  licence: Licence
  imagePrompt: string
}

const STYLE_SUFFIX =
  "Single character, full body, centred, facing the viewer, on a plain soft background. Character reference image, no text, no lettering, no logos, no watermark."

const CHARACTERS: Array<CharacterSpec> = [
  {
    key: "pebble",
    creator: 0,
    name: "Pebble the Lantern Moth",
    symbol: "PEBL",
    licence: "fan-noncommercial",
    description:
      "Pebble is a small, dusty-grey moth who carries a paper lantern twice her size so nobody else has to walk home in the dark. She is shy, speaks in whispers, and keeps a pocket full of crumbs for anyone who looks lost. Her wings have two pale spots that look like sleepy eyes. She lives in the gap behind an old bakery sign and thinks the moon is a very patient friend.",
    imagePrompt:
      "A small round dusty-grey moth girl with fluffy antennae, soft fuzzy body and two pale eye-spots on her wings, holding a glowing paper lantern bigger than herself, gentle shy smile. Soft watercolour storybook illustration, warm lantern glow, cream paper texture.",
  },
  {
    key: "brisket",
    creator: 1,
    name: "Sergeant Brisket",
    symbol: "BRSK",
    licence: "holder-commercial",
    description:
      "Sergeant Brisket is a stout old bulldog who has been the school crossing guard on Wicket Lane for eleven years and has never once let a duck cross unescorted. He takes his whistle very seriously and his naps even more seriously. Gruff on the outside, he remembers every child's birthday and keeps biscuits in his hat.",
    imagePrompt:
      "A stout elderly bulldog standing upright in a bright yellow crossing-guard vest and a peaked cap, holding a round stop sign, whistle on a cord, proud serious expression with droopy jowls. Bold flat vector illustration, 1960s mid-century print style, limited palette of mustard, teal and brick red.",
  },
  {
    key: "lumo",
    creator: 2,
    name: "Lumo of the Night Library",
    symbol: "LUMO",
    licence: "reserved",
    description:
      "Lumo is a deep-sea anglerfish who runs a lending library at the bottom of the ocean, reading by the light on the end of her own lure. She is calm, a little mysterious and very strict about overdue books. Visitors swim down with questions; Lumo answers with a book and a long, knowing pause.",
    imagePrompt:
      "A gentle deep-sea anglerfish librarian with round spectacles, a glowing teal lure lamp above her head, holding a stack of waterlogged books, calm knowing expression, tiny bubbles. Moody inky linocut print style, deep navy and black with glowing teal highlights.",
  },
  {
    key: "fennimore",
    creator: 3,
    name: "Fennimore Thistlewick",
    symbol: "FENN",
    licence: "fan-noncommercial",
    description:
      "Fennimore is an elderly hedgehog clockmaker who fixes every clock in the village and is late to absolutely everything. He is fussy about gears, kind about people, and talks to his tools when he thinks no one is listening. His spines are threaded with spare springs and the odd lost button.",
    imagePrompt:
      "An elderly hedgehog clockmaker with a magnifying loupe over one eye, tweed waistcoat, small brass gears and springs tucked in his spines, holding a pocket watch, warm fussy smile. Claymation style 3D render, handmade plasticine texture, soft studio lighting.",
  },
  {
    key: "grumbo",
    creator: 4,
    name: "Grumbo the Rain Cloud",
    symbol: "GRMB",
    licence: "holder-commercial",
    description:
      "Grumbo is a small storm cloud with big opinions. When he is annoyed it drizzles, when he is very annoyed it hails, and when someone hands him a cup of tea he produces a tiny, embarrassed rainbow. He insists he does not like anyone. The garden snails disagree and follow him everywhere.",
    imagePrompt:
      "A small grumpy grey rain cloud character with stubby arms, a furrowed brow and a pouting mouth, light drizzle falling beneath him, a tiny rainbow peeking out on one side, a couple of small snails looking up at him. Two-colour risograph print style, blue and pink ink, grainy texture.",
  },
  {
    key: "sal",
    creator: 5,
    name: "Saguaro Sal",
    symbol: "SAGU",
    licence: "reserved",
    description:
      "Sal is a tall, cheerful saguaro cactus who runs the only post office for two hundred miles of desert, riding her tumbleweed route at dawn. She is loud, brave and terrible at whispering, and she has never lost a letter. A small flowering bloom on her head opens whenever she gets good news.",
    imagePrompt:
      "A tall cheerful saguaro cactus woman wearing a wide-brim postal hat and a leather mail satchel, one pink flower blooming on her head, waving with one arm, big grin, desert sunrise colours. Detailed 32-bit pixel art sprite style, crisp pixels, warm orange and green palette.",
  },
]

// Pledges in order per launcher (backer index, USD). The last one of a full plan launches it.
const PLEDGES: Record<string, Array<[number, number]>> = {
  pebble: [[0, 1800], [1, 1250], [2, 2100], [3, 850]], // 6000 -> launch
  brisket: [[1, 2400], [4, 700], [0, 1500], [2, 1400]], // 6000 -> launch
  lumo: [[2, 900], [3, 2600], [4, 1300], [1, 1200]], // 6000 -> launch
  fennimore: [[0, 750], [4, 450]], // 1200 = 20%
  grumbo: [[1, 1100], [3, 1500], [4, 700]], // 3300 = 55%
  sal: [[0, 1600], [2, 2200], [3, 900], [4, 400]], // 5100 = 85%
  kiko: [[2, 1250], [4, 850]], // 2100 = 35%
}
const KIKO: Address = "0x4930428a5de11fc180e397e158e668fd026f331a"

// After launch: small trades (backer, side, USD for buys / share of the backer's bought tokens for sells).
type Trade = { backer: number; side: "buy"; usd: number } | { backer: number; side: "sell"; fraction: number }
const TRADES: Record<string, Array<Trade>> = {
  pebble: [
    { backer: 4, side: "buy", usd: 60 },
    { backer: 1, side: "buy", usd: 180 },
    { backer: 3, side: "buy", usd: 45 },
    { backer: 1, side: "sell", fraction: 0.4 },
    { backer: 0, side: "buy", usd: 120 },
  ],
  brisket: [
    { backer: 3, side: "buy", usd: 250 },
    { backer: 2, side: "buy", usd: 40 },
    { backer: 4, side: "buy", usd: 95 },
    { backer: 3, side: "sell", fraction: 0.3 },
    { backer: 1, side: "buy", usd: 150 },
  ],
  lumo: [
    { backer: 0, side: "buy", usd: 75 },
    { backer: 4, side: "buy", usd: 210 },
    { backer: 2, side: "buy", usd: 30 },
    { backer: 4, side: "sell", fraction: 0.5 },
    { backer: 3, side: "buy", usd: 110 },
  ],
}

// ------------------------------------------------------------------ state

interface WalletEntry {
  address: Address
  privateKey: Hex
}
interface Wallets {
  creators: Array<WalletEntry>
  backers: Array<WalletEntry>
}
interface CharState {
  image?: { url: string; hash: Hex; contentType: string; costUsd: number }
  prepared?: { manifestUri: string; manifestHash: Hex; meta: string; metaError: string | null }
  salt?: Hex
  deadline?: number
  createTx?: Hash
  launcher?: Address
  recorded?: boolean
  tradesDone?: number
  trades?: Array<Hash>
}
interface State {
  deployerSpentWei: string
  funded: Record<string, Hash>
  openrouterSpentUsd: number
  chars: Record<string, CharState>
}

function loadState(): State {
  if (!existsSync(STATE_FILE))
    return { deployerSpentWei: "0", funded: {}, openrouterSpentUsd: 0, chars: {} }
  return JSON.parse(readFileSync(STATE_FILE, "utf8")) as State
}
const state = loadState()
function save() {
  if (!DRY) writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n")
}
function cs(key: string): CharState {
  return (state.chars[key] ??= {})
}

function loadWallets(): Wallets {
  if (existsSync(WALLETS_FILE)) {
    chmodSync(WALLETS_FILE, 0o600)
    const w = JSON.parse(readFileSync(WALLETS_FILE, "utf8")) as Wallets
    if (w.creators.length !== N_CREATORS || w.backers.length !== N_BACKERS)
      throw new Error("Unexpected wallet count in .seed-wallets.json")
    return w
  }
  const mk = (): WalletEntry => {
    const privateKey = generatePrivateKey()
    return { address: privateKeyToAccount(privateKey).address, privateKey }
  }
  const w: Wallets = {
    creators: Array.from({ length: N_CREATORS }, mk),
    backers: Array.from({ length: N_BACKERS }, mk),
  }
  if (DRY) return w
  writeFileSync(WALLETS_FILE, JSON.stringify(w, null, 2) + "\n", { mode: 0o600 })
  chmodSync(WALLETS_FILE, 0o600)
  log(`created ${WALLETS_FILE} (mode 600)`)
  return w
}

// ------------------------------------------------------------------ utils

function log(...a: Array<unknown>) {
  console.log(new Date().toISOString().slice(11, 19), ...a)
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const usd = (n: number) => parseUnits(String(n), 18)
const fmtUsd = (v: bigint) => Number(formatUnits(v, 18)).toLocaleString("en-US", { maximumFractionDigits: 2 })

async function retry<T>(label: string, fn: () => Promise<T>, tries = 4): Promise<T> {
  let last: unknown
  for (let i = 1; i <= tries; i++) {
    try {
      return await fn()
    } catch (err) {
      last = err
      const msg = err instanceof Error ? err.message.split("\n")[0] : String(err)
      log(`  ! ${label} failed (attempt ${i}/${tries}): ${msg.slice(0, 220)}`)
      if (i < tries) await sleep(3000 * i)
    }
  }
  throw last
}

// ------------------------------------------------------------------ chain

const publicClient = createPublicClient({ chain: bscTestnet, transport: http(RPC, { retryCount: 3 }) })

function wallet(account: PrivateKeyAccount) {
  return createWalletClient({ account, chain: bscTestnet, transport: http(RPC, { retryCount: 3 }) })
}

async function gasPrice() {
  const p = await publicClient.getGasPrice()
  // Testnet mines at 0.1 gwei; never pay more than 1 gwei.
  return p > parseUnits("1", 9) ? parseUnits("1", 9) : p
}

/** Simulate, send, wait for the receipt, throw on revert. */
async function send(
  account: PrivateKeyAccount,
  req: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[]; value?: bigint },
  label: string
) {
  if (DRY) {
    log(`  [dry] ${label}`)
    return null
  }
  const { request } = await publicClient.simulateContract({ ...(req as object), account } as never)
  const hash = await wallet(account).writeContract({ ...(request as object), gasPrice: await gasPrice() } as never)
  const receipt = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 })
  if (receipt.status !== "success") throw new Error(`${label} reverted (${hash})`)
  log(`  ${label}: ${hash} (gas ${receipt.gasUsed})`)
  return receipt
}

// ------------------------------------------------------------------ app HTTP (server fns + SIWE)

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
  if (!fnIds.has(k)) {
    // The dev server's client build of the module carries the RPC ids of its server functions.
    const src = await (await fetch(`${APP}${file}`)).text()
    for (const m of src.matchAll(/export const (\w+) = [^\n]*?createClientRpc\("([^"]+)"\)/g))
      fnIds.set(`${file}#${m[1]}`, m[2])
    if (!fnIds.has(k)) throw new Error(`No server fn ${exportName} in ${file}`)
  }
  return fnIds.get(k)!
}

const CHAR_FNS = "/src/features/characters/functions.ts"
const baseHeaders = (cookie?: string): Record<string, string> => ({
  "x-tsr-serverFn": "true",
  accept: "application/json",
  origin: APP,
  "sec-fetch-site": "same-origin",
  ...(cookie ? { cookie } : {}),
})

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
    throw new Error(`${label}: HTTP ${res.status} ${String(msg).slice(0, 300)}`)
  }
  return typeof obj === "object" && obj && "result" in obj ? obj.result : obj
}

async function callFn<T>(exportName: string, data: unknown, opts: { method?: "GET" | "POST"; cookie?: string } = {}) {
  const id = await serverFnId(CHAR_FNS, exportName)
  const payload = JSON.stringify(await seroval.toJSONAsync({ data }))
  const method = opts.method ?? "POST"
  const url =
    method === "GET"
      ? `${APP}/_serverFn/${id}?${new URLSearchParams({ payload })}`
      : `${APP}/_serverFn/${id}`
  const res = await fetch(url, {
    method,
    headers: { ...baseHeaders(opts.cookie), ...(method === "POST" ? { "content-type": "application/json" } : {}) },
    body: method === "POST" ? payload : undefined,
  })
  return (await decodeFnResponse(res, exportName)) as T
}

async function callFnForm<T>(exportName: string, form: FormData, cookie: string) {
  const id = await serverFnId(CHAR_FNS, exportName)
  const res = await fetch(`${APP}/_serverFn/${id}`, { method: "POST", headers: baseHeaders(cookie), body: form })
  return (await decodeFnResponse(res, exportName)) as T
}

const sessions = new Map<string, string>()
async function signIn(account: PrivateKeyAccount): Promise<string> {
  const cached = sessions.get(account.address)
  if (cached) return cached
  const { nonce } = (await (await fetch(`${APP}/api/auth/nonce`, { headers: { "cache-control": "no-store" } })).json()) as {
    nonce: string
  }
  const u = new URL(APP)
  const message = createSiweMessage({
    domain: u.host,
    address: account.address,
    statement: "Sign in to Open Studio Protocol.",
    uri: u.origin,
    version: "1",
    chainId: DEPLOYMENT.chainId,
    nonce,
    issuedAt: new Date(),
    expirationTime: new Date(Date.now() + 10 * 60 * 1000),
  })
  const signature = await account.signMessage({ message })
  const res = await fetch(`${APP}/api/auth/verify`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: APP },
    body: JSON.stringify({ message, signature }),
  })
  if (!res.ok) throw new Error(`SIWE verify failed: ${res.status} ${await res.text()}`)
  const cookie = res.headers
    .getSetCookie()
    .map((c) => c.split(";")[0])
    .find((c) => c.startsWith("osp_session="))
  if (!cookie) throw new Error("SIWE verify returned no session cookie")
  const who = (await (await fetch(`${APP}/api/auth/session`, { headers: { cookie } })).json()) as {
    user: { address: string } | null
  }
  if (who.user?.address.toLowerCase() !== account.address.toLowerCase())
    throw new Error("Session does not resolve to the signing wallet")
  sessions.set(account.address, cookie)
  return cookie
}

interface ListItem {
  launcher: string
  symbol: string
  name: string
  creator: string
  status: string
}
async function listCharacters(): Promise<Array<ListItem>> {
  const r = await callFn<{ items: Array<ListItem> }>("listCharactersFn", {}, { method: "GET" })
  return r.items
}

// ------------------------------------------------------------------ steps

async function fundWallets(w: Wallets) {
  const key = process.env.DEPLOYER_PRIVATE_KEY as Hex | undefined
  if (!key) throw new Error("DEPLOYER_PRIVATE_KEY missing from .env")
  const deployer = privateKeyToAccount(key)
  if (deployer.address.toLowerCase() !== DEPLOYMENT.deployer.toLowerCase())
    throw new Error("DEPLOYER_PRIVATE_KEY does not match the testnet deployer")

  const plan: Array<{ to: Address; amount: bigint }> = []
  const all = [
    ...w.creators.map((c) => ({ addr: c.address, need: CREATOR_FUNDING })),
    ...w.backers.map((b) => ({ addr: b.address, need: BACKER_FUNDING })),
  ]
  for (const { addr, need } of all) {
    if (state.funded[addr]) continue
    const bal = await publicClient.getBalance({ address: addr })
    if (bal >= need) continue
    plan.push({ to: addr, amount: need - bal })
  }
  if (!plan.length) {
    log("funding: every wallet already funded")
    return
  }
  const gp = await gasPrice()
  const total = plan.reduce((s, p) => s + p.amount + 21_000n * gp, 0n)
  const spent = BigInt(state.deployerSpentWei)
  log(`funding: ${plan.length} transfers, ${formatEther(total)} tBNB (spent so far ${formatEther(spent)})`)
  if (spent + total > MAX_DEPLOYER_SPEND)
    throw new Error(`Funding would exceed the ${formatEther(MAX_DEPLOYER_SPEND)} tBNB deployer cap`)
  if (DRY) return

  const dw = wallet(deployer)
  let nonce = await publicClient.getTransactionCount({ address: deployer.address, blockTag: "pending" })
  for (const p of plan) {
    const before = await publicClient.getBalance({ address: p.to })
    let hash: Hash | null = null
    let landedWithoutHash = false
    for (let attempt = 1; attempt <= 4 && !hash && !landedWithoutHash; attempt++) {
      try {
        hash = await dw.sendTransaction({ to: p.to, value: p.amount, nonce, gas: 21_000n, gasPrice: gp })
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err)
        log(`  ! transfer to ${p.to} attempt ${attempt}: ${msg.split("\n")[0].slice(0, 160)}`)
        await sleep(4000 * attempt)
        // The send may have reached the node anyway: if the balance moved, do not resend.
        if ((await publicClient.getBalance({ address: p.to })) >= before + p.amount) landedWithoutHash = true
        nonce = await publicClient.getTransactionCount({ address: deployer.address, blockTag: "pending" })
      }
    }
    if (landedWithoutHash) {
      state.deployerSpentWei = (BigInt(state.deployerSpentWei) + p.amount + 21_000n * gp).toString()
      state.funded[p.to] = "0x"
      save()
      log(`  transfer to ${p.to} landed despite the error`)
      continue
    }
    if (!hash) throw new Error(`Could not fund ${p.to}`)
    const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 })
    if (r.status !== "success") throw new Error(`Funding tx reverted ${hash}`)
    const cost = p.amount + r.gasUsed * r.effectiveGasPrice
    state.deployerSpentWei = (BigInt(state.deployerSpentWei) + cost).toString()
    state.funded[p.to] = hash
    save()
    log(`  funded ${p.to} with ${formatEther(p.amount)} tBNB: ${hash}`)
    nonce++
  }
}

async function generateImage(spec: CharacterSpec) {
  const c = cs(spec.key)
  if (c.image) return c.image
  mkdirSync(IMAGE_CACHE, { recursive: true })
  const cached = ["png", "jpg", "jpeg", "webp"]
    .map((e) => path.join(IMAGE_CACHE, `${spec.key}.${e}`))
    .find((f) => existsSync(f))
  let bytes: Uint8Array
  let contentType: string
  let costUsd = 0
  if (cached) {
    bytes = new Uint8Array(readFileSync(cached))
    contentType = cached.endsWith(".png") ? "image/png" : cached.endsWith(".webp") ? "image/webp" : "image/jpeg"
    log(`  image: reusing ${path.relative(ROOT, cached)}`)
  } else {
    if (state.openrouterSpentUsd + IMAGE_PRICE_FALLBACK_USD * 1.5 > MAX_OPENROUTER_USD)
      throw new Error(`OpenRouter budget reached ($${state.openrouterSpentUsd.toFixed(4)})`)
    const apiKey = process.env.OPENROUTER_API_KEY
    if (!apiKey) throw new Error("OPENROUTER_API_KEY missing from .env")
    if (DRY) {
      log(`  [dry] generate image for ${spec.name}`)
      return { url: "https://example.invalid/x.png", hash: keccak256("0x00"), contentType: "image/png", costUsd: 0 }
    }
    const res = await fetch("https://openrouter.ai/api/v1/images", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json", "X-Title": "Open Studio Protocol" },
      body: JSON.stringify({
        model: IMAGE_MODEL,
        prompt: `${spec.imagePrompt} ${STYLE_SUFFIX}`,
        aspect_ratio: "1:1",
        resolution: "1K",
        response_format: "url",
        n: 1,
      }),
      signal: AbortSignal.timeout(180_000),
    })
    const text = await res.text()
    if (!res.ok) throw new Error(`OpenRouter ${res.status}: ${text.slice(0, 300)}`)
    const json = JSON.parse(text) as {
      data?: Array<{ url?: string; b64_json?: string; media_type?: string }>
      usage?: { cost?: number }
    }
    costUsd = typeof json.usage?.cost === "number" ? json.usage.cost : IMAGE_PRICE_FALLBACK_USD
    state.openrouterSpentUsd += costUsd
    save()
    const d = json.data?.[0]
    if (!d) throw new Error("OpenRouter returned no image")
    if (d.b64_json) {
      bytes = new Uint8Array(Buffer.from(d.b64_json, "base64"))
      contentType = d.media_type ?? "image/png"
    } else if (d.url) {
      const img = await fetch(d.url, { signal: AbortSignal.timeout(60_000) })
      if (!img.ok) throw new Error(`Image download ${img.status}`)
      bytes = new Uint8Array(await img.arrayBuffer())
      contentType = d.media_type ?? img.headers.get("content-type")?.split(";")[0] ?? "image/png"
    } else throw new Error("OpenRouter image has no url or b64_json")
    const ext = contentType === "image/png" ? "png" : contentType === "image/webp" ? "webp" : "jpg"
    writeFileSync(path.join(IMAGE_CACHE, `${spec.key}.${ext}`), bytes)
    log(`  image: generated ${bytes.length} bytes ${contentType}, cost $${costUsd.toFixed(4)}`)
  }
  return { bytes, contentType, costUsd }
}

async function launchCharacter(spec: CharacterSpec, w: Wallets, existing: Array<ListItem>) {
  const c = cs(spec.key)
  const creator = privateKeyToAccount(w.creators[spec.creator].privateKey)
  log(`character ${spec.name} ($${spec.symbol}) by ${creator.address}`)

  if (!c.launcher) {
    const found = existing.find(
      (e) => e.symbol === spec.symbol && e.creator.toLowerCase() === creator.address.toLowerCase()
    )
    if (found) c.launcher = getAddress(found.launcher)
  }
  if (!c.launcher && existing.some((e) => e.symbol === spec.symbol))
    throw new Error(`Ticker ${spec.symbol} is already used by another character`)

  if (!c.launcher && c.createTx) {
    const r = await publicClient.waitForTransactionReceipt({ hash: c.createTx, timeout: 180_000 })
    const [ev] = parseEventLogs({ abi: characterLauncherFactoryAbi, eventName: "CharacterLauncherCreated", logs: r.logs })
    if (r.status === "success" && ev) c.launcher = ev.args.launcher
    else delete c.createTx
    save()
  }

  if (!c.launcher) {
    const cookie = DRY ? "" : await signIn(creator)
    // 1. reference image (AI) -> upload through the wizard's upload server fn
    if (!c.image) {
      const img = await generateImage(spec)
      if ("bytes" in img) {
        const form = new FormData()
        const ext = img.contentType.split("/")[1]
        form.append("file", new File([Buffer.from(img.bytes)], `${spec.key}.${ext}`, { type: img.contentType }))
        if (DRY) log(`  [dry] upload image`)
        else {
          const up = await callFnForm<{ url: string; hash: Hex; contentType: string }>("uploadVariantImageFn", form, cookie)
          c.image = { url: up.url, hash: up.hash, contentType: up.contentType, costUsd: img.costUsd }
          save()
          log(`  uploaded ${up.url}`)
        }
      }
    }
    // 2. manifest + Flap metadata (prepareLaunchFn), as the wizard does
    if (!c.prepared && !DRY) {
      c.prepared = await callFn<NonNullable<CharState["prepared"]>>(
        "prepareLaunchFn",
        {
          name: spec.name,
          symbol: spec.symbol,
          description: spec.description,
          variants: [{ label: "Default", url: c.image!.url, hash: c.image!.hash, contentType: c.image!.contentType }],
          rightsAttested: true,
          licence: spec.licence,
        },
        { cookie }
      )
      save()
      log(`  manifest ${c.prepared.manifestHash}${c.prepared.metaError ? ` (Flap meta skipped: ${c.prepared.metaError})` : ` meta ${c.prepared.meta}`}`)
    }
    // 3. salt for a ...7777 token address (same CREATE2 rule as the wizard's worker)
    if (!c.salt) {
      const mined = mineLaunchSalt(() => toHex(randomBytes(32)), 5_000_000)
      if (!isVanityTokenAddress(predictTokenAddress(mined.salt))) throw new Error("bad salt")
      c.salt = mined.salt
      c.deadline = Math.floor(Date.now() / 1000) + DEADLINE_DAYS * 86400
      save()
      log(`  salt mined: token will be ${mined.token}`)
    }
    if (DRY) {
      log(`  [dry] Portal.newLauncher`)
      return
    }
    // 4. Portal.newLauncher(factory, abi.encode(CharacterConfig)) with the salt lock fee
    const fee = await publicClient.readContract({ address: flapAddresses.portal, abi: flapPortalAbi, functionName: "SALT_LOCK_FEE" })
    const data = encodeAbiParameters(characterConfigAbiParameters, [
      {
        name: spec.name,
        symbol: spec.symbol,
        meta: c.prepared!.meta,
        manifestHash: c.prepared!.manifestHash,
        manifestURI: c.prepared!.manifestUri,
        targetRaise: TARGET,
        deadline: BigInt(c.deadline!),
        salt: c.salt,
      },
    ])
    const portalAbi = [...flapPortalAbi, ...characterLauncherFactoryAbi.filter((x) => x.type === "error")] as const
    const { request } = await publicClient.simulateContract({
      account: creator,
      address: flapAddresses.portal,
      abi: portalAbi,
      functionName: "newLauncher",
      args: [DEPLOYMENT.characterLauncherFactory, data],
      value: fee,
    })
    const hash = await wallet(creator).writeContract({ ...(request as object), gasPrice: await gasPrice() } as never)
    c.createTx = hash
    save()
    const r = await publicClient.waitForTransactionReceipt({ hash, timeout: 180_000 })
    if (r.status !== "success") {
      delete c.createTx
      save()
      throw new Error(`newLauncher reverted ${hash}`)
    }
    const [ev] = parseEventLogs({ abi: characterLauncherFactoryAbi, eventName: "CharacterLauncherCreated", logs: r.logs })
    if (!ev) throw new Error("No CharacterLauncherCreated in receipt")
    c.launcher = ev.args.launcher
    save()
    log(`  launcher ${c.launcher} (tx ${hash}, gas ${r.gasUsed})`)
  } else log(`  launcher ${c.launcher} exists`)

  // 5. recordLaunchFn, as the wizard does right after the receipt
  if (!c.recorded && !DRY) {
    const cookie = await signIn(creator)
    await callFn("recordLaunchFn", { launcher: c.launcher }, { cookie }).catch((e: unknown) =>
      log(`  recordLaunch failed (indexer will pick it up): ${e instanceof Error ? e.message : e}`)
    )
    c.recorded = true
    save()
  }
}

async function ensureUsd(account: PrivateKeyAccount, amount: bigint) {
  const bal = await publicClient.readContract({ address: flapAddresses.usd, abi: erc20Abi, functionName: "balanceOf", args: [account.address] })
  if (bal >= amount) return
  // Mint the shortfall plus headroom so the next few steps need no further mint.
  const mint = ((amount - bal) / usd(1000) + 3n) * usd(1000)
  await send(account, { address: flapAddresses.usd, abi: usdAbi, functionName: "mint", args: [account.address, mint] }, `mint ${fmtUsd(mint)} USD`)
}

async function ensureAllowance(account: PrivateKeyAccount, token: Address, spender: Address, amount: bigint, label: string) {
  const a = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [account.address, spender] })
  if (a >= amount) return
  await send(account, { address: token, abi: erc20Abi, functionName: "approve", args: [spender, amount] }, `approve ${label}`)
}

async function pledgeAll(key: string, launcher: Address, w: Wallets) {
  const plan = PLEDGES[key]
  log(`pledges -> ${key} ${launcher}`)
  // Cumulative target per backer (a backer may appear once per launcher here).
  for (const [bi, amountUsd] of plan) {
    await retry(`pledge ${key} b${bi}`, async () => {
      const backer = privateKeyToAccount(w.backers[bi].privateKey)
      const [launched, mine] = await Promise.all([
        publicClient.readContract({ address: launcher, abi: characterLauncherAbi, functionName: "launched" }),
        publicClient.readContract({ address: launcher, abi: characterLauncherAbi, functionName: "contributions", args: [backer.address] }),
      ])
      if (launched) return log(`  b${bi}: already launched`)
      const want = usd(amountUsd)
      if (mine >= want) return log(`  b${bi}: already pledged ${fmtUsd(mine)}`)
      const delta = want - mine
      await ensureUsd(backer, delta)
      await ensureAllowance(backer, flapAddresses.usd, launcher, delta, `${fmtUsd(delta)} USD to launcher (b${bi})`)
      const r = await send(backer, { address: launcher, abi: characterLauncherAbi, functionName: "contribute", args: [delta] }, `b${bi} contribute ${fmtUsd(delta)} USD`)
      if (r && parseEventLogs({ abi: characterLauncherAbi, eventName: "Launched", logs: r.logs }).length)
        log(`  *** ${key} reached its target and launched`)
    })
  }
}

const routerExtraAbi = parseAbi([
  "function getAmountsOut(uint256 amountIn, address[] path) view returns (uint256[] amounts)",
])

async function tradeAll(key: string, launcher: Address, w: Wallets) {
  const c = cs(key)
  const plan = TRADES[key]
  if (!plan) return
  const token = await publicClient.readContract({ address: launcher, abi: characterLauncherAbi, functionName: "token" })
  if (!token || /^0x0+$/.test(token)) {
    log(`trades ${key}: not launched yet, skipping`)
    return
  }
  log(`trades -> ${key} token ${token}`)
  c.tradesDone ??= 0
  c.trades ??= []
  for (let i = c.tradesDone; i < plan.length; i++) {
    const t = plan[i]
    await retry(`trade ${key} #${i}`, async () => {
      const backer = privateKeyToAccount(w.backers[t.backer].privateKey)
      let amountIn: bigint
      let p: [Address, Address]
      if (t.side === "buy") {
        amountIn = usd(t.usd)
        p = [flapAddresses.usd, token]
        await ensureUsd(backer, amountIn)
      } else {
        const bal = await publicClient.readContract({ address: token, abi: erc20Abi, functionName: "balanceOf", args: [backer.address] })
        amountIn = (bal * BigInt(Math.round(t.fraction * 1000))) / 1000n
        if (amountIn === 0n) throw new Error("nothing to sell")
        p = [token, flapAddresses.usd]
      }
      await ensureAllowance(backer, p[0], flapAddresses.dexRouter, amountIn, `${t.side} input to router (b${t.backer})`)
      const amounts = await publicClient.readContract({ address: flapAddresses.dexRouter, abi: routerExtraAbi, functionName: "getAmountsOut", args: [amountIn, p] })
      // 3% tax on either side + 3% slippage room.
      const minOut = (amounts[1] * 97n * 97n) / 10_000n
      const r = await send(
        backer,
        {
          address: flapAddresses.dexRouter,
          abi: uniswapV2RouterAbi,
          functionName: "swapExactTokensForTokensSupportingFeeOnTransferTokens",
          args: [amountIn, minOut, p, backer.address, BigInt(Math.floor(Date.now() / 1000) + 1200)],
        },
        t.side === "buy" ? `b${t.backer} buy ${t.usd} USD of $${key}` : `b${t.backer} sell ${fmtUsd(amountIn)} tokens of $${key}`
      )
      if (r) {
        c.trades!.push(r.transactionHash)
        c.tradesDone = i + 1
        save()
        // Space trades over a few blocks so the chart has distinct points.
        const target = r.blockNumber + 3n
        while ((await publicClient.getBlockNumber()) < target) await sleep(1500)
      }
    })
  }
}

// ------------------------------------------------------------------ main

async function main() {
  process.loadEnvFile(path.join(ROOT, ".env"))
  const chainId = await publicClient.getChainId()
  if (chainId !== 97) throw new Error(`RPC is on chain ${chainId}, expected 97`)
  if (DEPLOYMENT.quoteToken.toLowerCase() !== flapAddresses.usd.toLowerCase()) throw new Error("quote token mismatch")
  log(`app ${APP}, rpc ${RPC}${DRY ? " (dry run)" : ""}`)

  const w = loadWallets()
  await fundWallets(w)

  const existing = await listCharacters()
  for (const spec of CHARACTERS) await retry(`launch ${spec.key}`, () => launchCharacter(spec, w, existing), 3)

  for (const spec of CHARACTERS) {
    const l = cs(spec.key).launcher
    if (l) await pledgeAll(spec.key, l, w)
  }
  await pledgeAll("kiko", KIKO, w)

  for (const spec of CHARACTERS) {
    const l = cs(spec.key).launcher
    if (l && TRADES[spec.key]) await tradeAll(spec.key, l, w)
  }

  // Summary straight from chain.
  log("summary (on-chain):")
  for (const [key, l] of [...CHARACTERS.map((s) => [s.key, cs(s.key).launcher] as const), ["kiko", KIKO] as const]) {
    if (!l) continue
    const [raised, launched, token] = await Promise.all([
      publicClient.readContract({ address: l, abi: characterLauncherAbi, functionName: "raised" }),
      publicClient.readContract({ address: l, abi: characterLauncherAbi, functionName: "launched" }),
      publicClient.readContract({ address: l, abi: characterLauncherAbi, functionName: "token" }),
    ])
    log(`  ${key.padEnd(10)} ${l} raised ${fmtUsd(raised).padStart(6)} ${launched ? `LIVE ${token}` : "funding"}`)
  }
  const dep = DEPLOYMENT.deployer
  log(`deployer spent by this script: ${formatEther(BigInt(state.deployerSpentWei))} tBNB; balance now ${formatEther(await publicClient.getBalance({ address: dep }))}`)
  log(`OpenRouter spent by this script: $${state.openrouterSpentUsd.toFixed(4)}`)
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? (err.stack ?? err.message) : err)
  process.exit(1)
})
