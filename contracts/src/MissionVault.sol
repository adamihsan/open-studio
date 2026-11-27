// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Initializable} from "solady/utils/Initializable.sol";
import {ReentrancyGuard} from "solady/utils/ReentrancyGuard.sol";
import {SafeTransferLib} from "solady/utils/SafeTransferLib.sol";
import {LibString} from "solady/utils/LibString.sol";
import {DirectLaunchVaultBase} from "src/flap/DirectLaunchVaultBase.sol";
import {ITokenDock} from "src/flap/ILaunchVaultSpec.sol";
import {IStrategy} from "src/flap/IStrategy.sol";
import {VaultUISchema, VaultMethodSchema, FieldDescriptor, ApproveAction} from "src/flap/IVaultSchemas.sol";
import {IXGeneralVerifier, XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";
import {CharacterEconomics as E} from "src/CharacterEconomics.sol";

/// @title MissionVault
/// @notice Per-character vault of a Character launch. It holds:
///           - quote (USD) revenue: the VAULT fee slot's share of the trading tax, plus anything `fund()`ed;
///           - the 25% mission token reserve, custodied in the Flap Token Dock.
///         The creator turns that budget into missions; participants prove on-chain (Flap X verifier) that they
///         posted a tweet carrying their join code; the platform attester ranks them off-chain and settles;
///         winners pull their rewards.
///
///         Quote buckets: every recognized quote unit sits in exactly one of `unallocatedQuote` (free mission
///         budget), `allocatedQuote` (reserved by open missions or owed to winners), the studio budget (AI content
///         generation, drawn by the platform operator) or the creator's claimable share. Recognized tax revenue is
///         split creator 60% / studio 10% / protocol `protocolRevenueBps` (20% by default, 0 allowed) / missions the
///         rest (10% by default, plus rounding dust); `fund()` adds 100% to the
///         mission budget and `fundStudio()` 100% to the studio budget. Revenue is recognized by balance delta
///         (`receive()` ping / `sync()` / any state-changing call), never by msg.value. Tokens follow the same split
///         (`unallocatedTokens` / `allocatedTokens`), with the balance in the Token Dock.
///
/// @dev Deployed per launch as an ERC1967 beacon proxy by `MissionVaultFactory`; upgrades are Guardian-only.
///      Every creator / attester function also accepts the Flap Guardian.
contract MissionVault is DirectLaunchVaultBase, Initializable, ReentrancyGuard, IStrategy {
    using SafeTransferLib for address;

    enum MissionStatus {
        None,
        Open,
        Settled,
        Cancelled
    }

    struct Mission {
        uint256 rewardQuote;
        uint256 rewardToken;
        uint256 awardedQuote;
        uint256 awardedToken;
        uint64 createdAt;
        uint64 deadline;
        MissionStatus status;
        uint32 entrantCount;
        uint32 winnerCount;
        string metadataURI;
    }

    struct Entrant {
        address account;
        uint128 xId;
        uint128 tweetId;
        uint64 joinedAt;
        string xHandle;
    }

    struct Reward {
        uint128 quote;
        uint128 token;
        bool claimed;
    }

    struct InitParams {
        address taxToken;
        address quoteToken;
        address launcher;
        address creator;
        address attester;
        address verifier;
        uint256 backerAmount;
        uint256 reserveAmount;
        address protocolTreasury;
        uint256 protocolRevenueBps;
    }

    uint256 public constant MAX_MISSION_TOKEN_BPS = E.MAX_MISSION_TOKEN_BPS;
    uint256 public constant MAX_MISSION_DURATION = E.MAX_MISSION_DURATION;
    uint256 public constant SETTLEMENT_GRACE = E.SETTLEMENT_GRACE;
    uint256 public constant MAX_WINNERS_PER_SETTLE = E.MAX_WINNERS_PER_SETTLE;
    uint256 public constant JOIN_CODE_HEX_CHARS = 10;
    uint256 public constant MAX_URI_BYTES = 512;

    address public factory;
    address public taxToken;
    address public quoteToken;
    /// @notice The CharacterLauncher that launched the token; receives the backers' share at launch.
    address public launcher;
    /// @notice The character's creator (the wallet that created the Launcher), who opens missions.
    address public creator;
    /// @notice Platform signer that settles missions.
    address public attester;
    /// @notice Flap X General Verifier (or a mock in tests / local dev).
    address public verifier;
    uint256 public backerAmount;
    uint256 public reserveAmount;
    bool public distributionInitialized;

    // ── quote budget ──
    /// @notice Balance-delta baseline: quote recognized and not paid out (== unallocated + allocated).
    uint256 public accountedQuote;
    uint256 public unallocatedQuote;
    uint256 public allocatedQuote;
    uint256 public totalRevenue; // tax and direct transfers recognized by delta
    uint256 public totalFunded; // through fund()
    uint256 public totalQuotePaid;

    // ── studio budget (AI content generation) ──
    uint256 internal _studioAvailable;
    uint256 public studioFunded; // fundStudio() + studio share of revenue
    uint256 public studioDrawn;

    // ── creator share ──
    uint256 internal _creatorAccrued;
    uint256 public creatorPaid;

    // ── protocol share ──
    address public protocolTreasury;
    uint256 public protocolRevenueBps;
    uint256 internal _protocolAccrued;
    uint256 public protocolPaid;

    // ── token budget (in the Token Dock) ──
    uint256 public unallocatedTokens;
    uint256 public allocatedTokens;
    uint256 public totalTokenPaid;

    uint256 public missionCount;
    mapping(uint256 missionId => Mission) internal _missions;
    mapping(uint256 missionId => Entrant[]) internal _entrants;
    mapping(uint256 missionId => mapping(address account => uint256 indexPlusOne)) internal _entrantIndex;
    mapping(uint256 missionId => mapping(uint128 xId => bool)) public xAccountJoined;
    mapping(uint128 tweetId => bool) public tweetUsed;
    mapping(uint256 missionId => mapping(address account => Reward)) internal _rewards;

    event RevenueSplit(
        uint256 amount,
        uint256 missionShare,
        uint256 studioShare,
        uint256 creatorShare,
        uint256 protocolShare,
        uint256 totalRevenue
    );
    event ProtocolClaimed(address indexed treasury, uint256 amount, uint256 totalPaid);
    event StudioFunded(address indexed from, uint256 amount, uint256 totalFunded);
    event StudioDrawn(uint256 amount, bytes32 indexed ref, uint256 totalDrawn);
    event CreatorClaimed(address indexed creator, uint256 amount, uint256 totalPaid);
    event Funded(address indexed from, uint256 amount);
    event ReserveDocked(uint256 reserveAmount, uint256 backerAmount, address launcher);
    event MissionCreated(
        uint256 indexed missionId, uint256 rewardQuote, uint256 rewardToken, uint64 deadline, string metadataURI
    );
    event Joined(
        uint256 indexed missionId, address indexed account, uint128 indexed xId, uint128 tweetId, string xHandle
    );
    event WinnerAwarded(uint256 indexed missionId, address indexed account, uint256 quoteAmount, uint256 tokenAmount);
    event MissionSettled(
        uint256 indexed missionId,
        uint256 winnerCount,
        uint256 awardedQuote,
        uint256 awardedToken,
        uint256 returnedQuote,
        uint256 returnedToken
    );
    event MissionCancelled(uint256 indexed missionId, uint256 returnedQuote, uint256 returnedToken);
    event RewardClaimed(uint256 indexed missionId, address indexed account, uint256 quoteAmount, uint256 tokenAmount);

    error ZeroAddress();
    error ZeroAmount();
    error NativeNotAccepted();
    error WrongToken(address token);
    error AlreadyInitialized();
    error WrongAmount(uint256 got, uint256 expected);
    error ReceivedLessThanSent(uint256 received, uint256 sent);
    error NotCreator(address caller);
    error NotAttester(address caller);
    error InsufficientQuoteBudget(uint256 requested, uint256 available);
    error InsufficientTokenBudget(uint256 requested, uint256 available);
    error MissionTokenCapExceeded(uint256 requested, uint256 cap);
    error BadDeadline(uint64 deadline);
    error BadMetadata();
    error EmptyReward();
    error NoSuchMission(uint256 missionId);
    error MissionNotOpen(uint256 missionId);
    error MissionEnded(uint256 missionId);
    error MissionNotEnded(uint256 missionId);
    error AlreadyJoined(uint256 missionId, address account);
    error XAccountAlreadyJoined(uint256 missionId, uint128 xId);
    error TweetAlreadyUsed(uint128 tweetId);
    error WrongJoinCode(string expected);
    error InvalidProof();
    error LengthMismatch();
    error TooManyWinners();
    error NotEntrant(address account);
    error DuplicateWinner(address account);
    error RewardsExceeded();
    error CannotCancel(uint256 missionId);
    error NothingToClaim();
    error NotStudioOperator(address caller);
    error InsufficientStudioBudget(uint256 requested, uint256 available);

    constructor() {
        _disableInitializers();
    }

    /// @dev Called once by the factory inside `newVault`, in the proxy-deploying transaction.
    function initialize(InitParams calldata c) external initializer {
        if (
            c.taxToken == address(0) || c.quoteToken == address(0) || c.launcher == address(0)
                || c.creator == address(0) || c.attester == address(0) || c.verifier == address(0)
        ) revert ZeroAddress();
        factory = msg.sender;
        taxToken = c.taxToken;
        quoteToken = c.quoteToken;
        launcher = c.launcher;
        creator = c.creator;
        attester = c.attester;
        verifier = c.verifier;
        backerAmount = c.backerAmount;
        reserveAmount = c.reserveAmount;
        protocolTreasury = c.protocolTreasury;
        protocolRevenueBps = c.protocolRevenueBps;
    }

    modifier onlyCreator() {
        if (msg.sender != creator && msg.sender != _getGuardian()) revert NotCreator(msg.sender);
        _;
    }

    modifier onlyAttester() {
        if (msg.sender != attester && msg.sender != _getGuardian()) revert NotAttester(msg.sender);
        _;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Reserve hand-off (Portal, once, during the launch)
    // ─────────────────────────────────────────────────────────────────────────

    /// @inheritdoc IStrategy
    /// @dev Pulls the whole non-pool supply, forwards the backers' share to the Launcher, docks the mission reserve.
    function initializeDistribution(address token, uint256 amount, bytes calldata, bytes32)
        external
        override
        onlyHub
        nonReentrant
    {
        if (token != taxToken) revert WrongToken(token);
        if (distributionInitialized) revert AlreadyInitialized();
        uint256 expected = backerAmount + reserveAmount;
        if (amount != expected) revert WrongAmount(amount, expected);
        distributionInitialized = true;

        uint256 before = SafeTransferLib.balanceOf(token, address(this));
        token.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = SafeTransferLib.balanceOf(token, address(this)) - before;
        if (received != amount) revert ReceivedLessThanSent(received, amount);

        token.safeTransfer(launcher, backerAmount);

        address router = _getTokenDockRouter(); // never cached
        token.safeApprove(router, reserveAmount);
        ITokenDock(router).deposit(token, reserveAmount);
        unallocatedTokens = reserveAmount;

        emit FlapDistributionInitialized(token, amount);
        emit ReserveDocked(reserveAmount, backerAmount, launcher);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Quote revenue
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Wake entry: the TaxProcessor transfers the ERC-20 quote, then pings with zero value. Storage only.
    receive() external payable {
        if (msg.value != 0) revert NativeNotAccepted();
        _sync();
    }

    /// @notice Permissionless: recognize quote that arrived without a ping.
    function sync() external nonReentrant {
        _sync();
    }

    /// @notice Add `amount` of the quote token to the free mission budget (approve this vault first). Anyone may
    ///         fund; the platform pushes creator earnings here.
    function fund(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _sync();
        uint256 before = _quoteBalance();
        quoteToken.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = _quoteBalance() - before;
        if (received == 0) revert ZeroAmount();
        accountedQuote += received;
        unallocatedQuote += received;
        totalFunded += received;
        emit Funded(msg.sender, received);
    }

    function _sync() internal {
        uint256 bal = _quoteBalance();
        uint256 accounted = accountedQuote;
        if (bal <= accounted) return;
        uint256 delta = bal - accounted;
        accountedQuote = bal;
        (uint256 missionShare, uint256 studioShare, uint256 creatorShare, uint256 protocolShare) = _split(delta);
        unallocatedQuote += missionShare;
        _studioAvailable += studioShare;
        studioFunded += studioShare;
        _creatorAccrued += creatorShare;
        _protocolAccrued += protocolShare;
        totalRevenue += delta;
        emit RevenueSplit(delta, missionShare, studioShare, creatorShare, protocolShare, totalRevenue);
    }

    /// @dev creator / studio / protocol = floor(amount * bps / 10000); missions = the rest (gets the dust).
    function _split(uint256 amount)
        internal
        view
        returns (uint256 missionShare, uint256 studioShare, uint256 creatorShare, uint256 protocolShare)
    {
        studioShare = amount * E.STUDIO_REVENUE_BPS / E.BPS;
        creatorShare = amount * E.CREATOR_REVENUE_BPS / E.BPS;
        protocolShare = amount * protocolRevenueBps / E.BPS;
        missionShare = amount - studioShare - creatorShare - protocolShare;
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Studio budget and creator share
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Add `amount` of the quote token to the studio budget (approve first). Open to anyone; the Launcher
    ///         calls it at launch with 10% of the raise.
    function fundStudio(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        _sync();
        uint256 before = _quoteBalance();
        quoteToken.safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = _quoteBalance() - before;
        if (received == 0) revert ZeroAmount();
        accountedQuote += received;
        _studioAvailable += received;
        studioFunded += received;
        emit StudioFunded(msg.sender, received, studioFunded);
    }

    /// @notice Platform operator (the attester) draws `amount` from the studio budget to pay for generations;
    ///         `ref` identifies the off-chain batch being reimbursed. Paid to the caller.
    function drawStudio(uint256 amount, bytes32 ref) external nonReentrant {
        if (msg.sender != attester) revert NotStudioOperator(msg.sender);
        if (amount == 0) revert ZeroAmount();
        _sync();
        if (amount > _studioAvailable) revert InsufficientStudioBudget(amount, _studioAvailable);
        _studioAvailable -= amount;
        studioDrawn += amount;
        accountedQuote -= amount;
        quoteToken.safeTransfer(msg.sender, amount);
        emit StudioDrawn(amount, ref, studioDrawn);
    }

    /// @notice Pay the creator its accrued share of the tax revenue. Always paid to `creator`.
    function claimCreator() external onlyCreator nonReentrant returns (uint256 amount) {
        _sync();
        amount = _creatorAccrued;
        if (amount == 0) revert NothingToClaim();
        _creatorAccrued = 0;
        creatorPaid += amount;
        accountedQuote -= amount;
        quoteToken.safeTransfer(creator, amount);
        emit CreatorClaimed(creator, amount, creatorPaid);
    }

    /// @notice Permissionless: pay the accrued protocol share to `protocolTreasury`.
    function claimProtocol() external nonReentrant returns (uint256 amount) {
        _sync();
        amount = _protocolAccrued;
        if (amount == 0) revert NothingToClaim();
        _protocolAccrued = 0;
        protocolPaid += amount;
        accountedQuote -= amount;
        quoteToken.safeTransfer(protocolTreasury, amount);
        emit ProtocolClaimed(protocolTreasury, amount, protocolPaid);
    }

    function _quoteBalance() internal view returns (uint256) {
        return SafeTransferLib.balanceOf(quoteToken, address(this));
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Missions
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice Open a mission, reserving `rewardQuote` and `rewardToken` from the free budget.
    function createMission(uint256 rewardQuote, uint256 rewardToken, uint64 deadline, string calldata metadataURI)
        external
        onlyCreator
        nonReentrant
        returns (uint256 missionId)
    {
        _sync();
        if (rewardQuote == 0 && rewardToken == 0) revert EmptyReward();
        if (deadline <= block.timestamp || deadline > block.timestamp + MAX_MISSION_DURATION) {
            revert BadDeadline(deadline);
        }
        uint256 uriLen = bytes(metadataURI).length;
        if (uriLen == 0 || uriLen > MAX_URI_BYTES) revert BadMetadata();
        if (rewardQuote > unallocatedQuote) revert InsufficientQuoteBudget(rewardQuote, unallocatedQuote);
        if (rewardToken > unallocatedTokens) revert InsufficientTokenBudget(rewardToken, unallocatedTokens);
        uint256 cap = maxMissionTokenReward();
        if (rewardToken > cap) revert MissionTokenCapExceeded(rewardToken, cap);

        unallocatedQuote -= rewardQuote;
        allocatedQuote += rewardQuote;
        unallocatedTokens -= rewardToken;
        allocatedTokens += rewardToken;

        missionId = ++missionCount;
        Mission storage m = _missions[missionId];
        m.rewardQuote = rewardQuote;
        m.rewardToken = rewardToken;
        m.createdAt = uint64(block.timestamp);
        m.deadline = deadline;
        m.status = MissionStatus.Open;
        m.metadataURI = metadataURI;
        emit MissionCreated(missionId, rewardQuote, rewardToken, deadline, metadataURI);
    }

    /// @notice Enter mission `missionId` with a Flap X-oracle proof that tweet `proof.tweetId` by `proof.xHandle`
    ///         contains `joinCode(missionId, msg.sender)`. One entry per wallet and per X account per mission;
    ///         a tweet can be used once across all missions.
    function join(uint256 missionId, XGeneralProof calldata proof, bytes calldata signature) external nonReentrant {
        Mission storage m = _mission(missionId);
        if (m.status != MissionStatus.Open) revert MissionNotOpen(missionId);
        if (block.timestamp >= m.deadline) revert MissionEnded(missionId);
        if (_entrantIndex[missionId][msg.sender] != 0) revert AlreadyJoined(missionId, msg.sender);
        if (xAccountJoined[missionId][proof.xId]) revert XAccountAlreadyJoined(missionId, proof.xId);
        if (tweetUsed[proof.tweetId]) revert TweetAlreadyUsed(proof.tweetId);
        string memory code = joinCode(missionId, msg.sender);
        if (keccak256(bytes(proof.substring)) != keccak256(bytes(code))) revert WrongJoinCode(code);
        if (!IXGeneralVerifier(verifier).verify(proof, signature)) revert InvalidProof();

        tweetUsed[proof.tweetId] = true;
        xAccountJoined[missionId][proof.xId] = true;
        _entrants[missionId].push(
            Entrant({
                account: msg.sender,
                xId: proof.xId,
                tweetId: proof.tweetId,
                joinedAt: uint64(block.timestamp),
                xHandle: proof.xHandle
            })
        );
        _entrantIndex[missionId][msg.sender] = _entrants[missionId].length;
        m.entrantCount += 1;
        emit Joined(missionId, msg.sender, proof.xId, proof.tweetId, proof.xHandle);
    }

    /// @notice Settle a mission after its deadline. Winners must be entrants; totals may not exceed the mission's
    ///         rewards; whatever is not awarded returns to the free budget.
    function settle(
        uint256 missionId,
        address[] calldata winners,
        uint256[] calldata quoteAmounts,
        uint256[] calldata tokenAmounts
    ) external onlyAttester nonReentrant {
        Mission storage m = _mission(missionId);
        if (m.status != MissionStatus.Open) revert MissionNotOpen(missionId);
        if (block.timestamp < m.deadline) revert MissionNotEnded(missionId);
        uint256 n = winners.length;
        if (quoteAmounts.length != n || tokenAmounts.length != n) revert LengthMismatch();
        if (n > MAX_WINNERS_PER_SETTLE) revert TooManyWinners();

        uint256 sumQ;
        uint256 sumT;
        for (uint256 i; i < n; ++i) {
            _award(missionId, winners[i], quoteAmounts[i], tokenAmounts[i]);
            sumQ += quoteAmounts[i];
            sumT += tokenAmounts[i];
        }
        if (sumQ > m.rewardQuote || sumT > m.rewardToken) revert RewardsExceeded();

        uint256 retQ = m.rewardQuote - sumQ;
        uint256 retT = m.rewardToken - sumT;
        allocatedQuote -= retQ;
        unallocatedQuote += retQ;
        allocatedTokens -= retT;
        unallocatedTokens += retT;
        m.awardedQuote = sumQ;
        m.awardedToken = sumT;
        m.winnerCount = uint32(n);
        m.status = MissionStatus.Settled;
        emit MissionSettled(missionId, n, sumQ, sumT, retQ, retT);
    }

    function _award(uint256 missionId, address w, uint256 q, uint256 t) internal {
        if (_entrantIndex[missionId][w] == 0) revert NotEntrant(w);
        Reward storage r = _rewards[missionId][w];
        if (r.quote != 0 || r.token != 0) revert DuplicateWinner(w);
        if (q == 0 && t == 0) revert ZeroAmount();
        if (q > type(uint128).max || t > type(uint128).max) revert RewardsExceeded();
        r.quote = uint128(q);
        r.token = uint128(t);
        emit WinnerAwarded(missionId, w, q, t);
    }

    /// @notice Cancel an open mission and return its budget. Allowed after the deadline when nobody joined, or
    ///         when the attester has not settled within SETTLEMENT_GRACE after the deadline.
    function cancelMission(uint256 missionId) external onlyCreator nonReentrant {
        Mission storage m = _mission(missionId);
        if (m.status != MissionStatus.Open) revert MissionNotOpen(missionId);
        bool noEntrantsAndEnded = m.entrantCount == 0 && block.timestamp >= m.deadline;
        bool settlementLapsed = block.timestamp >= uint256(m.deadline) + SETTLEMENT_GRACE;
        if (!noEntrantsAndEnded && !settlementLapsed) revert CannotCancel(missionId);

        allocatedQuote -= m.rewardQuote;
        unallocatedQuote += m.rewardQuote;
        allocatedTokens -= m.rewardToken;
        unallocatedTokens += m.rewardToken;
        m.status = MissionStatus.Cancelled;
        emit MissionCancelled(missionId, m.rewardQuote, m.rewardToken);
    }

    /// @notice Pull your reward for a settled mission (quote from the vault, tokens from the Token Dock).
    function claimReward(uint256 missionId) external nonReentrant returns (uint256 quoteAmount, uint256 tokenAmount) {
        Reward storage r = _rewards[missionId][msg.sender];
        quoteAmount = r.quote;
        tokenAmount = r.token;
        if (r.claimed || (quoteAmount == 0 && tokenAmount == 0)) revert NothingToClaim();
        r.claimed = true;

        if (quoteAmount != 0) {
            allocatedQuote -= quoteAmount;
            accountedQuote -= quoteAmount;
            totalQuotePaid += quoteAmount;
            quoteToken.safeTransfer(msg.sender, quoteAmount);
        }
        if (tokenAmount != 0) {
            allocatedTokens -= tokenAmount;
            totalTokenPaid += tokenAmount;
            ITokenDock(_getTokenDockRouter()).withdraw(taxToken, tokenAmount, msg.sender);
        }
        emit RewardClaimed(missionId, msg.sender, quoteAmount, tokenAmount);
    }

    // ─────────────────────────────────────────────────────────────────────────
    // Views
    // ─────────────────────────────────────────────────────────────────────────

    /// @notice The code a participant must put in their tweet: "osp-" + the first 10 lowercase hex chars of
    ///         keccak256(abi.encode(vault, missionId, account)).
    function joinCode(uint256 missionId, address account) public view returns (string memory) {
        bytes32 h = keccak256(abi.encode(address(this), missionId, account));
        uint256 prefix = uint256(h) >> (256 - JOIN_CODE_HEX_CHARS * 4);
        return string.concat("osp-", LibString.toHexStringNoPrefix(prefix, JOIN_CODE_HEX_CHARS / 2));
    }

    /// @notice Quote revenue that arrived but is not yet recognized (it is added to `unallocatedQuote` on next sync).
    function pendingRevenue() public view returns (uint256) {
        uint256 bal = _quoteBalance();
        return bal > accountedQuote ? bal - accountedQuote : 0;
    }

    /// @notice Budgets, with pending revenue folded into the free quote budget.
    function budgets()
        external
        view
        returns (uint256 freeQuote, uint256 reservedQuote, uint256 freeTokens, uint256 reservedTokens)
    {
        (uint256 pm,,,) = _split(pendingRevenue());
        return (unallocatedQuote + pm, allocatedQuote, unallocatedTokens, allocatedTokens);
    }

    /// @notice Studio budget available to draw now (includes the studio share of pending revenue).
    function studioBudget() external view returns (uint256) {
        (, uint256 ps,,) = _split(pendingRevenue());
        return _studioAvailable + ps;
    }

    /// @notice Creator share claimable now (includes the creator share of pending revenue).
    function creatorClaimable() external view returns (uint256) {
        (,, uint256 pc,) = _split(pendingRevenue());
        return _creatorAccrued + pc;
    }

    /// @notice Protocol share payable to the treasury now (includes the protocol share of pending revenue).
    function protocolClaimable() external view returns (uint256) {
        (,,, uint256 pp) = _split(pendingRevenue());
        return _protocolAccrued + pp;
    }

    /// @notice Largest `rewardToken` a single mission may reserve (5% of the initial mission reserve).
    function maxMissionTokenReward() public view returns (uint256) {
        return reserveAmount * MAX_MISSION_TOKEN_BPS / E.BPS;
    }

    /// @notice This vault's token balance in the Token Dock (should equal unallocated + allocated tokens).
    function dockedTokens() external view returns (uint256) {
        return ITokenDock(_getTokenDockRouter()).balanceOf(taxToken, address(this));
    }

    function getMission(uint256 missionId) external view returns (Mission memory) {
        return _mission(missionId);
    }

    function getEntrants(uint256 missionId, uint256 offset, uint256 limit)
        external
        view
        returns (Entrant[] memory page)
    {
        Entrant[] storage all = _entrants[missionId];
        uint256 n = all.length;
        if (offset >= n) return new Entrant[](0);
        uint256 end = offset + limit > n ? n : offset + limit;
        page = new Entrant[](end - offset);
        for (uint256 i = offset; i < end; ++i) {
            page[i - offset] = all[i];
        }
    }

    function hasJoined(uint256 missionId, address account) external view returns (bool) {
        return _entrantIndex[missionId][account] != 0;
    }

    function getEntrant(uint256 missionId, address account) external view returns (bool joined, Entrant memory e) {
        uint256 idx = _entrantIndex[missionId][account];
        if (idx == 0) return (false, e);
        return (true, _entrants[missionId][idx - 1]);
    }

    /// @notice Reward awarded to `account` in `missionId` and whether it was claimed.
    function claimable(uint256 missionId, address account)
        external
        view
        returns (uint256 quoteAmount, uint256 tokenAmount, bool claimed)
    {
        Reward memory r = _rewards[missionId][account];
        return (r.quote, r.token, r.claimed);
    }

    function _mission(uint256 missionId) internal view returns (Mission storage m) {
        m = _missions[missionId];
        if (m.status == MissionStatus.None) revert NoSuchMission(missionId);
    }

    function vaultSpecVersion() public pure returns (string memory) {
        return "pl-v1";
    }

    function version() public pure returns (string memory) {
        return "v1.0.0";
    }

    // ─────────────────────────────────────────────────────────────────────────
    // IDirectLaunchVault
    // ─────────────────────────────────────────────────────────────────────────

    /// @inheritdoc DirectLaunchVaultBase
    function description() public view override returns (string memory) {
        string memory head = string.concat(
            "MissionVault. Tax revenue split (bps): creator 6000, studio (AI content, drawn by the attester) 1000, protocol fee ",
            LibString.toString(protocolRevenueBps),
            " to ",
            LibString.toHexString(protocolTreasury),
            ", missions the rest. Missions: free ",
            LibString.toString(unallocatedQuote),
            ", reserved ",
            LibString.toString(allocatedQuote),
            " quote wei; studio ",
            LibString.toString(_studioAvailable),
            "; creator claimable ",
            LibString.toString(_creatorAccrued),
            ". Reserve: ",
            LibString.toString(reserveAmount),
            " tokens in the Flap Token Dock (free ",
            LibString.toString(unallocatedTokens),
            ", reserved ",
            LibString.toString(allocatedTokens),
            "); a mission may reserve at most 5% of it. "
        );
        return string.concat(
            head,
            "At launch ",
            LibString.toString(backerAmount),
            " tokens were forwarded to the launcher ",
            LibString.toHexString(launcher),
            " for its backers. The creator ",
            LibString.toHexString(creator),
            " opens missions; entrants join with an X proof; the attester ",
            LibString.toHexString(attester),
            " settles winners, who pull rewards with claimReward(). Unawarded rewards return to the budget."
        );
    }

    /// @inheritdoc DirectLaunchVaultBase
    function vaultUISchema() public pure override returns (VaultUISchema memory schema) {
        schema.vaultType = "MissionVault";
        schema.description = "Character vault: tax and a token reserve fund missions, a studio budget and the creator.";
        schema.methods = new VaultMethodSchema[](8);

        schema.methods[0].name = "budgets";
        schema.methods[0].description = "Mission budgets.";
        schema.methods[0].outputs = new FieldDescriptor[](4);
        schema.methods[0].outputs[0] = FieldDescriptor("freeQuote", "uint256", "Free quote budget", 18);
        schema.methods[0].outputs[1] = FieldDescriptor("reservedQuote", "uint256", "Quote reserved by missions", 18);
        schema.methods[0].outputs[2] = FieldDescriptor("freeTokens", "uint256", "Free token reserve", 18);
        schema.methods[0].outputs[3] = FieldDescriptor("reservedTokens", "uint256", "Tokens reserved by missions", 18);

        schema.methods[1].name = "fund";
        schema.methods[1].description = "Fund missions.";
        schema.methods[1].inputs = new FieldDescriptor[](1);
        schema.methods[1].inputs[0] = FieldDescriptor("amount", "uint256", "Quote amount", 18);
        schema.methods[1].approvals = new ApproveAction[](1);
        schema.methods[1].approvals[0] = ApproveAction("quoteToken", "amount");
        schema.methods[1].isWriteMethod = true;

        schema.methods[2].name = "joinCode";
        schema.methods[2].description = "Code to tweet to join.";
        schema.methods[2].inputs = new FieldDescriptor[](2);
        schema.methods[2].inputs[0] = FieldDescriptor("missionId", "uint256", "Mission id", 0);
        schema.methods[2].inputs[1] = FieldDescriptor("account", "address", "Your wallet", 0);
        schema.methods[2].outputs = new FieldDescriptor[](1);
        schema.methods[2].outputs[0] = FieldDescriptor("code", "string", "Join code", 0);

        schema.methods[3].name = "claimable";
        schema.methods[3].description = "Awarded reward.";
        schema.methods[3].inputs = new FieldDescriptor[](2);
        schema.methods[3].inputs[0] = FieldDescriptor("missionId", "uint256", "Mission id", 0);
        schema.methods[3].inputs[1] = FieldDescriptor("account", "address", "Account", 0);
        schema.methods[3].outputs = new FieldDescriptor[](3);
        schema.methods[3].outputs[0] = FieldDescriptor("quoteAmount", "uint256", "Quote reward", 18);
        schema.methods[3].outputs[1] = FieldDescriptor("tokenAmount", "uint256", "Token reward", 18);
        schema.methods[3].outputs[2] = FieldDescriptor("claimed", "bool", "Already claimed", 0);

        schema.methods[4].name = "claimReward";
        schema.methods[4].description = "Claim a mission reward.";
        schema.methods[4].inputs = new FieldDescriptor[](1);
        schema.methods[4].inputs[0] = FieldDescriptor("missionId", "uint256", "Mission id", 0);
        schema.methods[4].isWriteMethod = true;

        schema.methods[5].name = "sync";
        schema.methods[5].description = "Recognize new revenue.";
        schema.methods[5].isWriteMethod = true;

        schema.methods[6].name = "fundStudio";
        schema.methods[6].description = "Fund the studio budget.";
        schema.methods[6].inputs = new FieldDescriptor[](1);
        schema.methods[6].inputs[0] = FieldDescriptor("amount", "uint256", "Quote amount", 18);
        schema.methods[6].approvals = new ApproveAction[](1);
        schema.methods[6].approvals[0] = ApproveAction("quoteToken", "amount");
        schema.methods[6].isWriteMethod = true;

        schema.methods[7].name = "claimCreator";
        schema.methods[7].description = "Creator claims its share.";
        schema.methods[7].isWriteMethod = true;
    }
}
