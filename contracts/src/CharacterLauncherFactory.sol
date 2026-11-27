// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {LauncherFactoryBase} from "src/flap/LauncherFactoryBase.sol";
import {LauncherDataSchema, FieldDescriptor} from "src/flap/IVaultSchemas.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {
    IFlapPortalLens,
    GraduationFloorParams,
    GraduationFloorResultV2,
    LaunchQuoteConfig
} from "src/interfaces/IFlapPortalLens.sol";
import {CharacterLauncher, CharacterConfig} from "src/CharacterLauncher.sol";
import {CharacterEconomics as E} from "src/CharacterEconomics.sol";

/// @title CharacterLauncherFactory
/// @notice Launcher factory for `CharacterLauncher`, paired with `MissionVaultFactory`. Called by the Portal from
///         `Portal.newLauncher(factory, abi.encode(CharacterConfig))` with `msg.value == Portal.SALT_LOCK_FEE()`.
///
///         Strict checks (rejected, never defaulted): canonical encoding; name 1-64 bytes, symbol 1-16 bytes,
///         meta <= 512 bytes, manifestURI 1-512 bytes, non-zero manifestHash and salt; deadline in
///         (now, now + 30 days]; targetRaise meets the Portal's creation floor for the pool share (25% of supply, 50%+ of the raise) and
///         is at most MAX_TARGET.
///
///         Upgrades: Guardian only, through the beacon. No other privileged function.
contract CharacterLauncherFactory is LauncherFactoryBase {
    address public immutable hub;
    address public immutable guardian;
    address public immutable beacon;
    /// @notice The only vault factory every Launcher of this factory uses.
    address public immutable missionVaultFactory;
    /// @notice The raise / pool quote token (USD stablecoin).
    address public immutable quoteToken;
    /// @notice Receives the protocol share of every raise (may be zero only when `protocolRaiseBps == 0`).
    address public immutable protocolTreasury;
    /// @notice Protocol share of the raise in bps, fixed at deploy (0..MAX_PROTOCOL_RAISE_BPS; 0 = all to the pool).
    uint256 public immutable protocolRaiseBps;

    uint256 public constant MAX_TARGET = 10_000_000 ether;
    uint256 public constant MAX_RAISE_DURATION = 30 days;
    /// @notice `minTargetRaise()` is rounded up to a multiple of this (1,000 USD).
    uint256 public constant MIN_TARGET_STEP = 1_000 ether;
    uint256 public constant MAX_NAME_BYTES = 64;
    uint256 public constant MAX_SYMBOL_BYTES = 16;
    uint256 public constant MAX_URI_BYTES = 512;

    // Economics, mirrored as public constants for UIs.
    uint256 public constant TOTAL_SUPPLY = E.TOTAL_SUPPLY;
    uint256 public constant POOL_TOKEN = E.POOL_TOKEN;
    uint256 public constant BACKER_TOKENS = E.BACKER_TOKENS;
    uint256 public constant MISSION_RESERVE = E.MISSION_RESERVE;
    uint16 public constant BUY_TAX_BPS = E.BUY_TAX_BPS;
    uint16 public constant SELL_TAX_BPS = E.SELL_TAX_BPS;
    uint32 public constant TAX_DURATION = E.TAX_DURATION;
    uint16 public constant VAULT_FEE_BPS = E.VAULT_FEE_BPS;
    uint16 public constant LP_FEE_BPS = E.LP_FEE_BPS;
    uint256 public constant STUDIO_RAISE_BPS = E.STUDIO_RAISE_BPS;
    uint256 public constant MISSION_RAISE_BPS = E.MISSION_RAISE_BPS;
    uint256 public constant CREATOR_RAISE_BPS = E.CREATOR_RAISE_BPS;
    uint256 public constant MAX_PROTOCOL_RAISE_BPS = E.MAX_PROTOCOL_RAISE_BPS;

    address[] internal _launchers;
    mapping(address launcher => bool) public isLauncher;

    error ZeroAddress();
    error InvalidData();
    error InvalidField(string field);
    error QuoteNotEnabled(address quoteToken);
    error TargetBelowFloor(uint256 target, uint256 minTarget);
    error TargetTooHigh(uint256 target);
    error BadDeadline(uint64 deadline);
    error BadProtocolShare();

    event CharacterLauncherCreated(
        address indexed launcher,
        address indexed creator,
        bytes32 indexed manifestHash,
        string name,
        string symbol,
        string manifestURI,
        uint256 targetRaise,
        uint64 deadline,
        bytes32 salt
    );
    event FlapLauncherImplementationUpgraded(address implementation);

    constructor(
        address hub_,
        address guardian_,
        address missionVaultFactory_,
        address quoteToken_,
        address protocolTreasury_,
        uint256 protocolRaiseBps_
    ) {
        if (
            hub_ == address(0) || guardian_ == address(0) || missionVaultFactory_ == address(0)
                || quoteToken_ == address(0)
        ) revert ZeroAddress();
        hub = hub_;
        guardian = guardian_;
        missionVaultFactory = missionVaultFactory_;
        quoteToken = quoteToken_;
        if (protocolRaiseBps_ > E.MAX_PROTOCOL_RAISE_BPS) revert BadProtocolShare();
        if (protocolRaiseBps_ != 0 && protocolTreasury_ == address(0)) revert ZeroAddress();
        protocolTreasury = protocolTreasury_;
        protocolRaiseBps = protocolRaiseBps_;
        beacon = address(new UpgradeableBeacon(address(this), address(new CharacterLauncher())));
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    function _getGuardian() internal view override returns (address) {
        return guardian;
    }

    function _newLauncher(address creator, bytes calldata data) internal override returns (address launcher) {
        // abi.decode ignores trailing bytes: insist on the canonical encoding.
        CharacterConfig memory c = abi.decode(data, (CharacterConfig));
        if (keccak256(abi.encode(c)) != keccak256(data)) revert InvalidData();

        _checkLen(c.name, 1, MAX_NAME_BYTES, "name");
        _checkLen(c.symbol, 1, MAX_SYMBOL_BYTES, "symbol");
        _checkLen(c.meta, 0, MAX_URI_BYTES, "meta");
        _checkLen(c.manifestURI, 1, MAX_URI_BYTES, "manifestURI");
        if (c.manifestHash == bytes32(0)) revert InvalidField("manifestHash");
        if (c.salt == bytes32(0)) revert InvalidField("salt");
        if (c.deadline <= block.timestamp || c.deadline > block.timestamp + MAX_RAISE_DURATION) {
            revert BadDeadline(c.deadline);
        }
        if (c.targetRaise > MAX_TARGET) revert TargetTooHigh(c.targetRaise);
        uint256 minTarget = minTargetRaise();
        if (c.targetRaise < minTarget) revert TargetBelowFloor(c.targetRaise, minTarget);

        launcher = LibClone.deployDeterministicERC1967BeaconProxy(beacon, c.salt);
        CharacterLauncher(launcher).initialize{value: msg.value}(hub, creator, quoteToken, missionVaultFactory, c);
        isLauncher[launcher] = true;
        _launchers.push(launcher);
        emit CharacterLauncherCreated(
            launcher, creator, c.manifestHash, c.name, c.symbol, c.manifestURI, c.targetRaise, c.deadline, c.salt
        );
    }

    function _checkLen(string memory s, uint256 min, uint256 max, string memory field) internal pure {
        uint256 n = bytes(s).length;
        if (n < min || n > max) revert InvalidField(field);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Views
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice The Portal's creation floor for this factory's fixed supply split, as quote wei the POOL must hold
    ///         (read live from the Portal: base multiplier, no discount).
    function minPoolQuote() public view returns (uint256) {
        LaunchQuoteConfig memory q =
            IFlapPortalLens(hub).launchQuoteConfig(uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX), quoteToken);
        if (!q.enabled || q.quotePriceUsd == 0) revert QuoteNotEnabled(quoteToken);
        GraduationFloorResultV2 memory r = IFlapPortalLens(hub)
            .graduationFloorV2(
                GraduationFloorParams({
                    quoteToken: quoteToken,
                    quotePriceUsd: q.quotePriceUsd,
                    poolQuote: 1 ether,
                    poolToken: POOL_TOKEN,
                    totalSupply: TOTAL_SUPPLY,
                    vaultFactory: address(0)
                })
            );
        // ceil(createFloorUsd / price), both WAD.
        return (r.createFloorUsdWad * 1e18 + q.quotePriceUsd - 1) / q.quotePriceUsd;
    }

    /// @notice Share of the raise that seeds the pool, in bps (5000, or 5500 with no protocol share).
    function poolRaiseBps() public view returns (uint256) {
        return E.BPS - E.STUDIO_RAISE_BPS - E.MISSION_RAISE_BPS - E.CREATOR_RAISE_BPS - protocolRaiseBps;
    }

    /// @notice Quote that seeds the pool for a given raise (the slices are floored, the pool keeps the dust).
    function poolQuoteFor(uint256 targetRaise) public view returns (uint256) {
        return targetRaise - targetRaise * E.STUDIO_RAISE_BPS / E.BPS - targetRaise * E.MISSION_RAISE_BPS / E.BPS
            - targetRaise * E.CREATOR_RAISE_BPS / E.BPS - targetRaise * protocolRaiseBps / E.BPS;
    }

    /// @notice Unrounded minimum raise: ceil(minPoolQuote / poolShare). At or above it the pool gets at least
    ///         `minPoolQuote()` (the pool share is floored the other way, so dust only adds).
    function rawMinTargetRaise() public view returns (uint256) {
        uint256 bps = poolRaiseBps();
        return (minPoolQuote() * E.BPS + bps - 1) / bps;
    }

    /// @notice The smallest accepted `targetRaise`: `rawMinTargetRaise()` rounded UP to a multiple of
    ///         MIN_TARGET_STEP (1,000 USD); an exact multiple is kept.
    function minTargetRaise() public view returns (uint256) {
        return roundUpToStep(rawMinTargetRaise());
    }

    /// @notice Round `amount` up to a multiple of MIN_TARGET_STEP (exact multiples unchanged).
    function roundUpToStep(uint256 amount) public pure returns (uint256) {
        return (amount + MIN_TARGET_STEP - 1) / MIN_TARGET_STEP * MIN_TARGET_STEP;
    }

    function launchersCount() external view returns (uint256) {
        return _launchers.length;
    }

    function launcherAt(uint256 i) external view returns (address) {
        return _launchers[i];
    }

    /// @notice A page of launchers, newest last.
    function getLaunchers(uint256 offset, uint256 limit) external view returns (address[] memory page) {
        uint256 n = _launchers.length;
        if (offset >= n) return new address[](0);
        uint256 end = offset + limit > n ? n : offset + limit;
        page = new address[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = _launchers[i];
        }
    }

    /// @notice The Launcher address `salt` will produce (deterministic beacon proxy keyed by the launch salt).
    function predictLauncher(bytes32 salt) external view returns (address) {
        return LibClone.predictDeterministicAddressERC1967BeaconProxy(beacon, salt, address(this));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Upgrades (Guardian only)
    // ─────────────────────────────────────────────────────────────────────────

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
        emit FlapLauncherImplementationUpgraded(newImplementation);
    }

    function beaconImplementation() external view returns (address) {
        return UpgradeableBeacon(beacon).implementation();
    }

    function launcherDataSchema() external pure override returns (LauncherDataSchema memory schema) {
        schema.description =
            "Character IP launch: backers raise a USD stablecoin; at the target the token launches with 25% of the supply and 50% of the raise in the pool; the raise also funds the studio (10%) and mission (10%) budgets and pays the creator (25%) and the protocol fee (see protocolRaiseBps); 50% of the supply is claimable by backers pro rata and 25% is a mission reserve in the character's Mission Vault, which also receives 83.33% of the 3%/3% trading tax. Missed targets refund after the deadline.";
        FieldDescriptor[] memory f = new FieldDescriptor[](8);
        f[0] = FieldDescriptor("name", "string", "Token name (1-64 bytes)", 0);
        f[1] = FieldDescriptor("symbol", "string", "Token symbol (1-16 bytes)", 0);
        f[2] = FieldDescriptor("meta", "string", "Flap metadata CID", 0);
        f[3] = FieldDescriptor("manifestHash", "bytes32", "Digest of the character variant manifest", 0);
        f[4] = FieldDescriptor("manifestURI", "string", "Character variant manifest URI", 0);
        f[5] = FieldDescriptor("targetRaise", "uint256", "USD target (at least minTargetRaise())", 18);
        f[6] = FieldDescriptor("deadline", "time", "Raise deadline (at most 30 days ahead)", 0);
        f[7] = FieldDescriptor("salt", "bytes32", "Vanity-mined launch salt (token ends in 7777)", 0);
        schema.fields = f;
    }
}
