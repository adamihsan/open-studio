// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "solady/utils/Initializable.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {IPortalTypes, IPortal} from "src/flap/IPortal.sol";
import {LauncherBase} from "src/flap/LauncherBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {LaunchExtensionHelper} from "src/flap/LaunchExtensionHelper.sol";
import {LauncherDescription} from "src/flap/LauncherHelper.sol";
import {CharacterEconomics as E} from "src/CharacterEconomics.sol";

/// @notice The vault entries the Launcher calls right after the launch.
interface IMissionVaultFunding {
    function fundStudio(uint256 amount) external;
    function fund(uint256 amount) external;
}

/// @notice The deploy-time protocol parameters the Launcher reads from its factory at initialization.
interface ICharacterLauncherFactoryParams {
    function protocolTreasury() external view returns (address);
    function protocolRaiseBps() external view returns (uint256);
}

// Display copy for `description()`. Developer constants: nothing to JSON-escape.
string constant CHARACTER_TITLE_ZH = unicode"角色 IP 众筹发射";
string constant CHARACTER_TITLE_EN = "Character IP launch";
string constant CHARACTER_SUMMARY_ZH =
    unicode"支持者用稳定币为角色众筹。达到目标后代币发射：25% 供应与 50% 募资进入流动池；募资另外 10% 进入工作室预算（AI 内容生成）、10% 进入任务预算、25% 直接支付给创作者，其余（若有）为协议费，比例见任务金库说明。50% 供应按出资比例归支持者，25% 作为任务储备。交易税买卖各 3%，主要进入任务金库，分给创作者、工作室、任务与协议。未达到目标时，支持者可在截止后全额退款。";
string constant CHARACTER_SUMMARY_EN =
    "Backers fund a character in a stablecoin. When the target is met the token launches: 25% of the supply and 50% of the raise seed the pool; of the raise, 10% funds the studio budget (AI content generation), 10% the mission budget, 25% is paid to the creator, and any remainder is a protocol fee stated by the vault. Backers claim 50% of the supply pro rata (the same price per token as the opening pool), 25% is a mission reserve. The 3% buy / 3% sell tax mostly flows to the Mission Vault and is split between the creator, the studio, missions and the protocol. If the target is missed, backers refund in full after the deadline.";

/// @notice Payload for `Portal.newLauncher(characterLauncherFactory, abi.encode(CharacterConfig))`.
/// @param name         Token name (1-64 bytes).
/// @param symbol       Token symbol (1-16 bytes).
/// @param meta         Flap token metadata CID (from Flap's IPFS upload), stored by the token as `metaURI`.
/// @param manifestHash keccak256 (or any 32-byte digest) of the character variant manifest. Non-zero.
/// @param manifestURI  Where the manifest lives (ipfs://..., https://...). 1-512 bytes.
/// @param targetRaise  Quote (USD, 18 decimals) to raise. All of it seeds the pool. Must meet the Portal floor.
/// @param deadline     Unix time after which an unlaunched raise is refundable. At most 30 days ahead.
/// @param salt         Launch salt; the token address CREATE2(Portal, salt, EIP-1167(tokenImpl)) must end in 7777.
struct CharacterConfig {
    string name;
    string symbol;
    string meta;
    bytes32 manifestHash;
    string manifestURI;
    uint256 targetRaise;
    uint64 deadline;
    bytes32 salt;
}

/// @title CharacterLauncher
/// @notice Crowd-raises a stablecoin for a character, then launches its Flap Pool Launch tax token.
///
///         Distribution design: the launch's single `Distribution` routes the whole non-pool supply (75%) to the
///         paired MissionVault (`target = VAULT`). In `initializeDistribution` the vault forwards the backers' 50%
///         to this Launcher and docks the 25% mission reserve in the Token Dock. Backers then `claim()` here.
///
/// @dev Deployed by `CharacterLauncherFactory` as an ERC1967 beacon proxy (Guardian-only upgrades).
contract CharacterLauncher is LauncherBase, Initializable, ReentrancyGuard {
    using SafeTransferLib for address;

    enum Status {
        Funding, // accepting contributions
        Launched, // token live, backers claim
        Refunding // deadline passed without a launch, backers refund
    }

    /// @notice Everything a UI needs in one call.
    struct LauncherInfo {
        address creator;
        address quoteToken;
        address vaultFactory;
        uint256 targetRaise;
        uint256 raised;
        uint64 deadline;
        Status status;
        uint256 backerCount;
        address token;
        address pool;
        address vault;
        string name;
        string symbol;
        string meta;
        bytes32 manifestHash;
        string manifestURI;
    }

    uint256 public constant TOTAL_SUPPLY = E.TOTAL_SUPPLY;
    uint256 public constant POOL_TOKEN = E.POOL_TOKEN;
    uint256 public constant BACKER_TOKENS = E.BACKER_TOKENS;
    uint256 public constant MISSION_RESERVE = E.MISSION_RESERVE;
    uint256 public constant STUDIO_RAISE_BPS = E.STUDIO_RAISE_BPS;
    uint256 public constant MISSION_RAISE_BPS = E.MISSION_RAISE_BPS;
    uint256 public constant CREATOR_RAISE_BPS = E.CREATOR_RAISE_BPS;

    address public hub;
    address public factory;
    address public creator;
    address public quoteToken;
    address public vaultFactory;
    bytes32 public launchSalt;
    uint256 public targetRaise;
    /// @notice Receives the protocol share of the raise (read from the factory at initialization).
    address public protocolTreasury;
    /// @notice Protocol share of the raise in bps (0 = none; it then stays in the pool).
    uint256 public protocolRaiseBps;
    uint64 public deadline;

    string public name;
    string public symbol;
    string public meta;
    bytes32 public manifestHash;
    string public manifestURI;

    uint256 public raised;
    uint256 public backerCount;
    mapping(address account => uint256 amount) public contributions;

    bool public launched;
    /// @notice True only while the Portal launch call runs; the paired vault factory checks it.
    bool public launching;

    address public token;
    address public pool;
    address public vault;
    mapping(address account => uint256 amount) public claimed;
    uint256 public totalClaimed;

    event ManifestCommitted(bytes32 indexed manifestHash, string manifestURI);
    event Contributed(address indexed account, uint256 amount, uint256 totalRaised);
    event Launched(address indexed token, address indexed pool, address indexed vault);
    event RaiseDistributed(
        uint256 poolQuote, uint256 studioAmount, uint256 missionAmount, uint256 creatorAmount, uint256 protocolAmount
    );
    event Refunded(address indexed account, uint256 amount);
    event Claimed(address indexed account, uint256 amount);

    error InvalidConfig();
    error SaleClosed();
    error ZeroAmount();
    error AlreadyLaunched();
    error LaunchInProgress();
    error QuoteTransferMismatch(uint256 received, uint256 expected);
    error BackerShareMissing(uint256 balance);
    error NotLaunched();
    error NothingToClaim();
    error RefundUnavailable();
    error NothingToRefund();

    constructor() {
        _disableInitializers();
    }

    /// @dev Called once by the factory. Locks the launch salt itself (the Portal records the Launcher as locker),
    ///      so `msg.value` must be exactly `Portal.SALT_LOCK_FEE()`.
    function initialize(
        address hub_,
        address creator_,
        address quoteToken_,
        address vaultFactory_,
        CharacterConfig calldata c
    ) external payable initializer {
        if (hub_ == address(0) || creator_ == address(0) || quoteToken_ == address(0) || vaultFactory_ == address(0)) {
            revert InvalidConfig();
        }
        if (c.salt == bytes32(0) || c.targetRaise == 0 || c.deadline <= block.timestamp) revert InvalidConfig();

        hub = hub_;
        factory = msg.sender;
        creator = creator_;
        quoteToken = quoteToken_;
        vaultFactory = vaultFactory_;
        launchSalt = c.salt;
        targetRaise = c.targetRaise;
        deadline = c.deadline;
        name = c.name;
        symbol = c.symbol;
        meta = c.meta;
        manifestHash = c.manifestHash;
        manifestURI = c.manifestURI;
        protocolTreasury = ICharacterLauncherFactoryParams(msg.sender).protocolTreasury();
        protocolRaiseBps = ICharacterLauncherFactoryParams(msg.sender).protocolRaiseBps();

        uint256 fee = IPortal(hub_).SALT_LOCK_FEE();
        if (msg.value != fee) revert InvalidConfig();
        IPortal(hub_).lockSalt{value: fee}(c.salt, uint8(IPortalTypes.LaunchKind.DIRECT_V2_POOL_TAX));

        emit ManifestCommitted(c.manifestHash, c.manifestURI);
    }

    function _getHub() internal view override returns (address) {
        return hub;
    }

    /// @inheritdoc LauncherBase
    function _description() internal view override returns (LauncherDescription memory d) {
        d.name = name;
        d.symbol = symbol;
        d.quoteToken = quoteToken;
        d.targetRaise = targetRaise;
        d.poolTokenRatio = (POOL_TOKEN * 1e18) / TOTAL_SUPPLY;
        d.titleZh = CHARACTER_TITLE_ZH;
        d.titleEn = CHARACTER_TITLE_EN;
        d.summaryZh = CHARACTER_SUMMARY_ZH;
        d.summaryEn = CHARACTER_SUMMARY_EN;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Raise
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Contribute up to `amount` of the quote token (approve this Launcher first). Only what is still
    ///         needed is pulled: the excess above the target is never taken. The contribution that reaches the
    ///         target launches the token in the same transaction.
    /// @return accepted The amount actually pulled and credited.
    function contribute(uint256 amount) external nonReentrant returns (uint256 accepted) {
        if (launched) revert AlreadyLaunched();
        if (launching) revert LaunchInProgress();
        if (block.timestamp >= deadline) revert SaleClosed();
        if (amount == 0) revert ZeroAmount();

        uint256 needed = targetRaise - raised;
        accepted = amount < needed ? amount : needed;

        uint256 before = _quoteBalance();
        quoteToken.safeTransferFrom(msg.sender, address(this), accepted);
        uint256 received = _quoteBalance() - before;
        if (received != accepted) revert QuoteTransferMismatch(received, accepted);

        if (contributions[msg.sender] == 0) ++backerCount;
        contributions[msg.sender] += accepted;
        raised += accepted;
        emit Contributed(msg.sender, accepted, raised);

        if (raised == targetRaise) _launch();
    }

    /// @notice After the deadline without a launch, pull back your whole contribution. No admin involved.
    function refund() external nonReentrant {
        if (launched || block.timestamp < deadline) revert RefundUnavailable();
        uint256 amount = contributions[msg.sender];
        if (amount == 0) revert NothingToRefund();

        contributions[msg.sender] = 0;
        raised -= amount;
        quoteToken.safeTransfer(msg.sender, amount);
        emit Refunded(msg.sender, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Launch
    // ─────────────────────────────────────────────────────────────────────────

    function _launch() private {
        IPortalTypes.CreateTaxTokenParams memory p = _buildParams();
        // The whole non-pool supply goes to this launch's vault, which forwards the backers' share back here.
        Distribution memory dist = Distribution({
            target: DistributionTarget.VAULT, strategy: address(0), amount: uint128(E.DISTRIBUTED_TOKEN), configData: ""
        });
        IPortalTypes.CreatorBuyParams memory noBuy;

        address hub_ = hub;
        uint256 poolQuote = poolQuoteAmount();
        quoteToken.safeApprove(hub_, poolQuote);
        launching = true;
        (address token_, address pool_) = IPortal(hub_).launchTaxTokenV2(p, dist, noBuy);
        launching = false;
        quoteToken.safeApprove(hub_, 0);

        (address vault_,) = IPortal(hub_).getLaunchVault(token_);
        uint256 bal = _balanceOf(token_, address(this));
        if (bal < BACKER_TOKENS) revert BackerShareMissing(bal);

        // The vault only exists once launchTaxTokenV2 has run, so the rest of the raise is distributed right after
        // it, in the same transaction: if any of it fails the whole launch (and the triggering contribution) reverts.
        (, uint256 studio, uint256 missions, uint256 toCreator, uint256 toProtocol) = raiseSplit();
        quoteToken.safeApprove(vault_, studio + missions);
        IMissionVaultFunding(vault_).fundStudio(studio);
        IMissionVaultFunding(vault_).fund(missions);
        quoteToken.safeTransfer(creator, toCreator);
        if (toProtocol != 0) quoteToken.safeTransfer(protocolTreasury, toProtocol);
        emit RaiseDistributed(poolQuote, studio, missions, toCreator, toProtocol);

        launched = true;
        token = token_;
        pool = pool_;
        vault = vault_;
        emit Launched(token_, pool_, vault_);
    }

    function _buildParams() private view returns (IPortalTypes.CreateTaxTokenParams memory p) {
        p.name = name;
        p.symbol = symbol;
        p.meta = meta;
        p.totalSupply = TOTAL_SUPPLY;
        p.salt = launchSalt;
        p.quoteToken = quoteToken;
        p.dexId = 0;
        p.poolQuote = poolQuoteAmount();
        p.poolToken = POOL_TOKEN;
        p.buyTaxRate = E.BUY_TAX_BPS;
        p.sellTaxRate = E.SELL_TAX_BPS;
        p.taxDuration = E.TAX_DURATION;
        p.antiFarmerDuration = E.ANTI_FARMER_DURATION;
        p.feeConfigs = _feeConfigs();
        p.exemptAddrs = new address[](0);
        (p.extensionID, p.extensionData) = LaunchExtensionHelper.encodeCreator(creator);
    }

    /// @dev VAULT 8333 (MissionVault, vaultData = this Launcher), LP 1667. No burn.
    function _feeConfigs() private view returns (IPortalTypes.FeeConfig[] memory fees) {
        fees = new IPortalTypes.FeeConfig[](2);
        fees[0] = IPortalTypes.FeeConfig({
            feeType: IPortalTypes.FeeSlotType.VAULT,
            bps: E.VAULT_FEE_BPS,
            configData: abi.encode(
                IPortalTypes.FeeConfigVault({vaultFactory: vaultFactory, vaultData: abi.encode(address(this))})
            )
        });
        fees[1] = IPortalTypes.FeeConfig({feeType: IPortalTypes.FeeSlotType.LP_BPS, bps: E.LP_FEE_BPS, configData: ""});
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Backer claims
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Claim your pro-rata share of the 50% backer allocation.
    function claim() external nonReentrant returns (uint256 amount) {
        if (!launched) revert NotLaunched();
        uint256 entitled = _entitled(msg.sender);
        amount = entitled - claimed[msg.sender];
        if (amount == 0) revert NothingToClaim();

        claimed[msg.sender] = entitled;
        totalClaimed += amount;
        token.safeTransfer(msg.sender, amount);
        emit Claimed(msg.sender, amount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Views
    // ─────────────────────────────────────────────────────────────────────────

    function status() public view returns (Status) {
        if (launched) return Status.Launched;
        if (block.timestamp >= deadline) return Status.Refunding;
        return Status.Funding;
    }

    function contributionOf(address account) external view returns (uint256) {
        return contributions[account];
    }

    /// @notice Tokens `account` can claim now (0 before the launch).
    function claimable(address account) external view returns (uint256) {
        if (!launched) return 0;
        return _entitled(account) - claimed[account];
    }

    /// @notice Tokens `account` will be entitled to in total if/once the token launches.
    function entitlementOf(address account) external view returns (uint256) {
        return _entitled(account);
    }

    /// @notice How the raise is split at launch. Each slice is floor(targetRaise * bps / 10000); the pool gets the rest
    ///         (50% plus rounding dust, plus the protocol share when it is configured to 0).
    function raiseSplit()
        public
        view
        returns (uint256 pool_, uint256 studio, uint256 missions, uint256 toCreator, uint256 toProtocol)
    {
        uint256 r = targetRaise;
        studio = r * E.STUDIO_RAISE_BPS / E.BPS;
        missions = r * E.MISSION_RAISE_BPS / E.BPS;
        toCreator = r * E.CREATOR_RAISE_BPS / E.BPS;
        toProtocol = r * protocolRaiseBps / E.BPS;
        pool_ = r - studio - missions - toCreator - toProtocol;
    }

    /// @notice Quote seeded into the pool at launch.
    function poolQuoteAmount() public view returns (uint256 pool_) {
        (pool_,,,,) = raiseSplit();
    }

    function remaining() external view returns (uint256) {
        return targetRaise - raised;
    }

    function info() external view returns (LauncherInfo memory i) {
        i.creator = creator;
        i.quoteToken = quoteToken;
        i.vaultFactory = vaultFactory;
        i.targetRaise = targetRaise;
        i.raised = raised;
        i.deadline = deadline;
        i.status = status();
        i.backerCount = backerCount;
        i.token = token;
        i.pool = pool;
        i.vault = vault;
        i.name = name;
        i.symbol = symbol;
        i.meta = meta;
        i.manifestHash = manifestHash;
        i.manifestURI = manifestURI;
    }

    function version() external pure returns (string memory) {
        return "v1.0.0";
    }

    function _entitled(address account) internal view returns (uint256) {
        return contributions[account] * BACKER_TOKENS / targetRaise;
    }

    function _quoteBalance() internal view returns (uint256) {
        return _balanceOf(quoteToken, address(this));
    }

    function _balanceOf(address t, address a) internal view returns (uint256) {
        return SafeTransferLib.balanceOf(t, a);
    }
}
