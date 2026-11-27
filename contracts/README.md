# Open Studio Protocol: contracts

Flap Pool Launch contracts for character IP launches (BNB Hack Bangkok, "Flap Track: Build on Pool Launch").
Foundry project, solc 0.8.26, BSC testnet (chainId 97).

## Architecture

| Contract | Role |
|---|---|
| `CharacterLauncherFactory` | Flap `LauncherFactoryBase` (`lf-v1`). Called by the Portal from `Portal.newLauncher(factory, abi.encode(CharacterConfig))`. Validates the config (incl. the Portal's creation floor) and deploys a `CharacterLauncher` beacon proxy. |
| `CharacterLauncher` | Flap `LauncherBase`. Locks the launch salt, takes USD contributions, launches the tax token when the target is hit, serves backer claims and refunds. |
| `MissionVaultFactory` | Flap `DirectLaunchVaultFactoryBase` (`pl-v1`). Called by the Portal during the launch; only serves Launchers from the paired `CharacterLauncherFactory`. Holds the attester and X verifier addresses (immutable). |
| `MissionVault` | Flap `DirectLaunchVaultBase` + `IStrategy`. Receives the VAULT share of the tax (USD), 20% of the raise (10% studio, 10% missions) and the 25% mission reserve (docked in the Flap Token Dock). Holds four USD buckets: missions (X-proof joins, attester settlement, reward claims), the studio budget (AI content generation, drawn by the platform operator), the creator share and the protocol share. |
| `PlatformXVerifier` | Default verifier for testnet deployments: the platform server checks the tweet and signs an EIP-712 proof; `verify` returns true only for a 65-byte low-s signature by `signer()` (owner can rotate it). Same `verify(XGeneralProof, bytes)` interface as Flap's verifier, so `MissionVault` is unchanged. |
| `MockXVerifier` | **Local dev only.** Accepts any X proof. |
| `src/flap/*` | Flap's canonical spec and bases, copied verbatim from `flap-sh/FlapPoolLaunchVaultExample@29334f6` (MIT headers kept). Do not modify. |

Both Launchers and Vaults are ERC1967 beacon proxies whose beacons are owned by their factory; `upgradeVaultImplementation` is Guardian-only and is the only upgrade path. Creator/attester functions on the vault also accept the Flap Guardian (Flap low-risk convention).

Credits: the former `CreditDeposit` contract was removed; content generation is paid on-chain from each character's studio budget.

Vendored libraries (no submodules): `lib/solady` (acd959a, MIT) and `lib/forge-std` (978ac6f, MIT/Apache-2.0), source and licenses only.

## Launch flow

```
creator ── Portal.newLauncher{value: SALT_LOCK_FEE}(CharacterLauncherFactory, abi.encode(CharacterConfig))
             └─ factory validates, deploys CharacterLauncher, which calls Portal.lockSalt itself
backers ── USD.approve(launcher) ; launcher.contribute(amount)        (only the missing amount is pulled)
             └─ the contribution that reaches targetRaise launches in the same tx:
                launcher ── Portal.launchTaxTokenV2(p, Distribution{VAULT, 50% of supply}, noBuy)
                Portal ── MissionVaultFactory.newVault(...)  → MissionVault (beacon proxy keyed by token)
                Portal ── seeds the PancakeSwap V2 pool: 25% supply + 50% of the raise
                Portal ── MissionVault.initializeDistribution(token, 750M)
                            ├─ 500M → CharacterLauncher (backer claims)
                            └─ 250M → Token Dock (mission reserve)
                launcher ── right after launchTaxTokenV2 returns, same tx:
                            vault.fundStudio(10%) ; vault.fund(10%) ; creator ← 25% ; treasury ← 5%
backers ── launcher.claim()                     after a missed deadline: launcher.refund()
trading ── tax accrues in the token's TaxProcessor; anyone calls TaxProcessor.dispatch()
             → 83.33% of the dispatched fee share is transferred to the vault + zero-value ping (16.67% to LP)
             → the vault splits it: creator 60% / protocol 20% / studio 10% / missions 10% (+ dust)
creator ── vault.createMission(rewardQuote, rewardToken, deadline, metadataURI)
anyone  ── vault.fund(amount) / vault.fundStudio(amount)   (top up missions / studio)
operator── vault.drawStudio(amount, batchRef)    (attester pays for AI generations from the studio budget)
creator ── vault.claimCreator()
fans    ── tweet vault.joinCode(missionId, wallet) ; POST verifyx.taxed.fun/prove ; vault.join(missionId, proof, sig)
attester── vault.settle(missionId, winners, quoteAmounts, tokenAmounts)   (after the deadline)
winners ── vault.claimReward(missionId)
```

## Economics (src/CharacterEconomics.sol)

- **Supply** 1,000,000,000: 25% pool, 50% backers (pro-rata claim), 25% mission reserve (Token Dock). Backers pay R for 500M tokens and the pool opens at 0.5R for 250M, so the backer cost per token equals the opening pool price (asserted in the journey test).
- **Raise split** of `targetRaise` R, executed in the launch tx: 10% studio budget (`fundStudio`), 10% mission budget (`fund`), 25% paid to the creator, `protocolRaiseBps` (default 500 = 5%) paid to the protocol treasury; the pool gets the rest (50% by default). Each slice is `floor(R × bps / 10000)`; the rounding dust stays in the pool. Refunds before launch are always 100%.
- **Floor:** the pool quote must meet the Portal creation floor, $750 × totalSupply/poolToken = **3,000 USD** today (`minPoolQuote()`). `rawMinTargetRaise()` = ceil(minPoolQuote / pool share) = **6,000 USD** today, and `minTargetRaise()` rounds it up to a multiple of 1,000 USD (exact multiples kept) = **6,000 USD**. With no protocol share the raw value is 5,454.545454545454545455 and the rounded minimum is still 6,000. Targets below `minTargetRaise()` revert `TargetBelowFloor`. Max target 10M USD; raise window ≤ 30 days.
- **Tax** 3% buy / 3% sell for 365 days; fee slots VAULT 8333 / LP_BPS 1667 (no burn), accepted by the Portal. Of the 3%: creator 1.5, protocol 0.5, studio 0.25, missions 0.25 (all via the vault) and LP 0.5.
- **Vault revenue split** (each recognized amount x): `creator = floor(x × 60%)`, `studio = floor(x × 10%)`, `protocol = floor(x × protocolRevenueBps)` (default 2000), `missions = x − the rest` (10% by default, plus the dust). `fund()` is 100% missions, `fundStudio()` 100% studio.
- **Protocol shares** are deploy-time parameters (`PROTOCOL_TREASURY`, `PROTOCOL_RAISE_BPS` ≤ 500, `PROTOCOL_REVENUE_BPS` ≤ 2000; 0 allowed, as needed for a commission-free mainnet version). A 0 raise share goes to the pool, a 0 revenue share to missions. They cannot be changed after deployment.
- **Payouts:** `drawStudio(amount, ref)` is attester-only (the platform operator, not the Guardian), pays the caller, capped by the studio budget. `claimCreator()` (creator or Guardian) always pays the creator. `claimProtocol()` is permissionless and always pays the treasury.
- **USD invariant:** `balance == missionFree + missionReserved (incl. unclaimed awards) + studioBudget + creatorClaimable + protocolClaimable`; the views include pending, unrecognized revenue (asserted throughout the tests).
- **Missions:** `rewardToken` ≤ 5% of the initial reserve (12.5M tokens) per mission; mission duration ≤ 90 days; at most 500 winners per settle; if the attester does not settle within 14 days after the deadline the creator can cancel and recover the budget. A mission without entrants can be cancelled after its deadline.

## Join codes and the X verifier

`joinCode(missionId, account) = "osp-" + first 10 lowercase hex chars of keccak256(abi.encode(vault, missionId, account))`.
`join` requires `proof.substring == joinCode(missionId, msg.sender)`, one entry per wallet and per X account (`xId`) per mission, and each `tweetId` once across all missions (replay guard), then calls `IXGeneralVerifier.verify`.

Proofs: `POST https://verifyx.taxed.fun/prove?chain_id=97` with `{"tweet_id": "...", "substring": "osp-..."}` (no credentials). Response fields map to `XGeneralProof{tweetId: tweet_id, xHandle: x_handle, xId: x_id, substring}` and `signature`.

**Known issue (found on a fork):** the oracle signs `chain_id=97` proofs with `0xDE3C6ceF…0d87` (the mainnet oracle key), but the testnet verifier's `oracleKey()` is `0xE93960A4…B9e5`, so the testnet verifier currently returns `false` for every real proof. The same proof against the mainnet verifier verifies (`test_realXVerifier_mainnet`). Until Flap fixes the testnet key, real joins through Flap's verifier revert `InvalidProof`; that is why testnet deployments default to `PlatformXVerifier`, and the local chain uses `MockXVerifier`.

### Platform-signed proofs (PlatformXVerifier)

Typed data (exported in `addresses.ts` as `platformXVerifierTypes`, `platformXVerifierDomain(chainId, verifier)`, `platformXProofTypedData(...)` for viem `signTypedData`):

```
domain      { name: "OSP X Verifier", version: "1", chainId, verifyingContract: <PlatformXVerifier> }
primaryType XGeneralProof(uint128 tweetId,string xHandle,uint128 xId,string substring)
```

The server signs `{tweetId, xHandle (lowercase), xId, substring = vault.joinCode(missionId, wallet)}` after checking the tweet; the vault still enforces the join code and the replay guards. `test_digestMatchesViem` pins a digest and signature produced by viem. Deployments record `xVerifierKind` (`mock` | `platform` | `external`).

## Salt mining (client side)

`token = CREATE2(deployer = Portal 0x000042108465206185A077Edc3F3fd2b49060000, salt = raw launch salt, initCodeHash)`, where
`initCodeHash = keccak256(0x3d602d80600a3d3981f3363d3d373d3d3d363d73 ++ 0x7777c57ff7dc441c1715b2e36fa581c48B782222 ++ 0x5af43d82803e903d91602b57fd5bf3)`
`= 0xc7e15deb24b23c120ed65985516639441790ec6e89090f4aa0a87169aa9c2730` (standard EIP-1167; note Solady's `LibClone.predictDeterministicAddress` uses a different proxy and does NOT match). The address must end in `7777`; draw random 32-byte salts (~65k tries). Verified against the token the Portal deployed (`test_saltFormulaMatchesPortal`). The generated `addresses.ts` exports `predictTokenAddress`, `mineLaunchSalt`, `TAX_TOKEN_INIT_CODE_HASH`.

## Commands

```bash
cd contracts
export PATH="$HOME/.foundry/bin:$PATH"

forge build
forge test                       # fork tests against BSC testnet (latest block)
FORK_BLOCK=<n> forge test        # pin a block (faster reruns, RPC cache)
# BSC_TESTNET_RPC_URL overrides the default https://bsc-testnet-rpc.publicnode.com

./script/dev-chain.sh            # anvil fork (chainId 97, 127.0.0.1:8545, 1s blocks) + deploy + web bindings
DETACH=1 ./script/dev-chain.sh   # same, leave anvil in the background
forge script script/SeedLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --slow   # optional demo data

# testnet deploy (PlatformXVerifier by default; attester, X signer and owners default to the deployer)
DEPLOYER_PRIVATE_KEY=0x... DEPLOYMENT_NAME=testnet [ATTESTER=0x..] [X_SIGNER=0x..] [X_VERIFIER_OWNER=0x..] \
  [PROTOCOL_TREASURY=0x..] [PROTOCOL_RAISE_BPS=500] [PROTOCOL_REVENUE_BPS=2000] \
  forge script script/Deploy.s.sol:Deploy --rpc-url https://bsc-testnet-rpc.publicnode.com --broadcast --slow
node script/export-abi.mjs       # regenerate web/src/contracts/generated/{abis,addresses}.ts
```

Deploy env: `DEPLOYER_PRIVATE_KEY` (required), `DEPLOYMENT_NAME` (`local`|`testnet`), `ATTESTER` (mission settler and studio operator), `X_SIGNER` (PlatformXVerifier signer, default `ATTESTER`), `X_VERIFIER_OWNER` (may rotate the signer, default deployer), `X_VERIFIER` (use an existing verifier instead, e.g. Flap's `0x236C…9932`, kind `external`), `USE_MOCK_X_VERIFIER` (local only, refused for testnet), `PROTOCOL_TREASURY` (default deployer), `PROTOCOL_RAISE_BPS` (default 500, max 500), `PROTOCOL_REVENUE_BPS` (default 2000, max 2000), `QUOTE_TOKEN`. Output: `deployments/<name>.json`.

## Notes for production

- Mainnet needs Flap's audit and factory enablement; the testnet Portal does not enforce it today, so the tests run without any admin prank. Unapproved vaults use the OpenTokenDock (they move to the VerifiedTokenDock automatically once whitelisted).
- Tax is not pushed by trading: it accumulates in the TaxProcessor and reaches the vault only when someone calls `TaxProcessor.dispatch()` (permissionless). The vault recognizes it by balance delta (zero-value ping, `sync()`, or any state-changing call).
- The attester is immutable per factory; rotating it means deploying a new factory pair.
