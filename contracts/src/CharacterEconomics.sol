// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title CharacterEconomics
/// @notice The fixed launch economics shared by `CharacterLauncher`, its factory and `MissionVaultFactory`.
///         The two protocol shares are deploy-time parameters of the factories (0 allowed); everything else is here.
/// @dev Change them here (and redeploy both factories) to tweak the model.
library CharacterEconomics {
    uint256 internal constant BPS = 10_000;

    // ── Supply ────────────────────────────────────────────────────────────────
    uint256 internal constant TOTAL_SUPPLY = 1_000_000_000 ether;
    /// @dev 25% seeded into the V2 pool with 50% of the raise: backers (R for 50% of supply) pay the opening pool
    ///      price (0.5R for 25%), R / 500M per token either way.
    uint256 internal constant POOL_BPS = 2500;
    /// @dev 50% claimable pro rata by backers (held by the Launcher after the launch).
    uint256 internal constant BACKER_BPS = 5000;
    /// @dev 25% mission reserve (held by the Mission Vault in the Token Dock).
    uint256 internal constant RESERVE_BPS = 2500;

    uint256 internal constant POOL_TOKEN = TOTAL_SUPPLY * POOL_BPS / BPS;
    uint256 internal constant BACKER_TOKENS = TOTAL_SUPPLY * BACKER_BPS / BPS;
    uint256 internal constant MISSION_RESERVE = TOTAL_SUPPLY * RESERVE_BPS / BPS;
    /// @dev Everything not in the pool goes through the launch's single Distribution (target = VAULT).
    uint256 internal constant DISTRIBUTED_TOKEN = BACKER_TOKENS + MISSION_RESERVE;

    // ── Tax ───────────────────────────────────────────────────────────────────
    uint16 internal constant BUY_TAX_BPS = 300;
    uint16 internal constant SELL_TAX_BPS = 300;
    /// @dev How long the token is taxed after launch.
    uint32 internal constant TAX_DURATION = 365 days;
    uint32 internal constant ANTI_FARMER_DURATION = 1 days;

    // ── Fee slots (sum = 10000) ───────────────────────────────────────────────
    /// @dev Of the 3% tax: 0.5 points to LP (1667 bps, closest to 1/6) and 2.5 points to the vault (8333 bps).
    uint16 internal constant VAULT_FEE_BPS = 8333;
    uint16 internal constant LP_FEE_BPS = 1667;

    // ── Raise split (bps of targetRaise; the pool takes the rest, incl. rounding dust) ──
    uint256 internal constant STUDIO_RAISE_BPS = 1000; // inference: vault studio budget
    uint256 internal constant MISSION_RAISE_BPS = 1000; // vault mission budget
    uint256 internal constant CREATOR_RAISE_BPS = 2500; // paid to the creator at launch
    /// @dev Upper bound of the deploy-time protocol share of the raise (default 500 = 5%; 0 = none, goes to the pool).
    uint256 internal constant MAX_PROTOCOL_RAISE_BPS = 500;

    // ── Vault revenue split (bps of each recognized amount; missions take the rest, incl. dust) ──
    uint256 internal constant CREATOR_REVENUE_BPS = 6000;
    uint256 internal constant STUDIO_REVENUE_BPS = 1000;
    /// @dev Upper bound of the deploy-time protocol share of vault revenue (default 2000; 0 = none, goes to missions).
    uint256 internal constant MAX_PROTOCOL_REVENUE_BPS = 2000;
    // Missions: 10000 - creator - studio - protocol (1000 with the default protocol share).

    // ── Missions ──────────────────────────────────────────────────────────────
    /// @dev One mission may reserve at most 5% of the initial mission reserve.
    uint256 internal constant MAX_MISSION_TOKEN_BPS = 500;
    uint256 internal constant MAX_MISSION_DURATION = 90 days;
    /// @dev If the attester has not settled this long after a deadline, the creator may cancel and recover.
    uint256 internal constant SETTLEMENT_GRACE = 14 days;
    uint256 internal constant MAX_WINNERS_PER_SETTLE = 500;
}
