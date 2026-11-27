// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {console2} from "forge-std/Test.sol";
import {Ownable} from "solady/auth/Ownable.sol";
import {IPortalTypes} from "src/flap/IPortal.sol";
import {Distribution} from "src/flap/Distribution.sol";
import {IXGeneralVerifier, XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";
import {IMintableERC20} from "src/interfaces/IExternal.sol";
import {IFlapTaxToken, IFlapTaxProcessor} from "src/interfaces/IFlapPortalUI.sol";
import {CharacterLauncher, CharacterConfig} from "src/CharacterLauncher.sol";
import {CharacterLauncherFactory} from "src/CharacterLauncherFactory.sol";
import {MissionVault} from "src/MissionVault.sol";
import {MissionVaultFactory} from "src/MissionVaultFactory.sol";
import {TokenAddressLib} from "src/TokenAddressLib.sol";
import {CharacterForkBase} from "test/CharacterForkBase.sol";

contract CharacterRulesForkTest is CharacterForkBase {
    uint256 internal constant TARGET = 6_000 ether; // raise slices: pool 3000, studio 600, missions 600, creator 1500, protocol 300

    // ───────────────────────── helpers ─────────────────────────

    function _launchedWithBudget(bytes32 seed, uint256 budget) internal returns (CharacterLauncher l, MissionVault v) {
        (l, v) = _launched(seed, TARGET);
        if (budget > 0) {
            vm.startPrank(creator);
            usd.approve(address(v), budget);
            v.fund(budget);
            vm.stopPrank();
        }
    }

    function _mission(MissionVault v, uint256 q, uint256 t, uint256 duration) internal returns (uint256 id) {
        vm.prank(creator);
        id = v.createMission(q, t, uint64(block.timestamp + duration), "ipfs://m");
    }

    function _one(address a) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = a;
    }

    function _oneU(uint256 a) internal pure returns (uint256[] memory r) {
        r = new uint256[](1);
        r[0] = a;
    }

    // ───────────────────────── Launcher ─────────────────────────

    function test_refundPath() public {
        CharacterLauncher l = _newLauncher(_config("refund", TARGET));
        _contribute(l, alice, 500 ether);
        _contribute(l, bob, 300 ether);
        assertEq(l.raised(), 800 ether);
        assertEq(l.backerCount(), 2);
        assertEq(l.entitlementOf(alice), 500 ether * 500_000_000 ether / TARGET);
        assertEq(l.claimable(alice), 0);

        vm.prank(alice);
        vm.expectRevert(CharacterLauncher.RefundUnavailable.selector);
        l.refund();

        vm.warp(l.deadline());
        assertEq(uint8(l.status()), uint8(CharacterLauncher.Status.Refunding));
        vm.startPrank(carol);
        usd.approve(address(l), 100 ether);
        vm.expectRevert(CharacterLauncher.SaleClosed.selector);
        l.contribute(100 ether);
        vm.stopPrank();

        uint256 before = usd.balanceOf(alice);
        vm.prank(alice);
        l.refund();
        assertEq(usd.balanceOf(alice) - before, 500 ether, "alice refunded in full");
        vm.prank(alice);
        vm.expectRevert(CharacterLauncher.NothingToRefund.selector);
        l.refund();
        vm.prank(bob);
        l.refund();
        assertEq(l.raised(), 0);
        assertEq(usd.balanceOf(address(l)), 0);
        vm.prank(bob);
        vm.expectRevert(CharacterLauncher.NotLaunched.selector);
        l.claim();
    }

    function test_floor_factoryRejectsBelowPortalCreationFloor() public {
        assertEq(launcherFactory.minPoolQuote(), 3_000 ether, "$750 x 4 at a 25% pool, USD at $1");
        assertEq(launcherFactory.poolRaiseBps(), 5000);
        uint256 minT = launcherFactory.minTargetRaise();
        assertEq(minT, 6_000 ether, "the pool gets 50% of the raise");
        assertEq(launcherFactory.poolQuoteFor(minT), 3_000 ether);

        CharacterConfig memory c = _config("floor-low", minT - 1);
        uint256 fee = portal.SALT_LOCK_FEE();
        vm.startPrank(creator);
        vm.expectRevert(abi.encodeWithSelector(CharacterLauncherFactory.TargetBelowFloor.selector, minT - 1, minT));
        portal.newLauncher{value: fee}(address(launcherFactory), abi.encode(c));
        vm.stopPrank();

        // Exactly at the minimum launches with the exact five-way split.
        uint256 creatorBefore = usd.balanceOf(creator);
        uint256 treasuryBefore = usd.balanceOf(treasury);
        (CharacterLauncher l, MissionVault v) = _launched("floor-exact", minT);
        assertTrue(l.launched());
        (uint256 pool_, uint256 studio, uint256 missions, uint256 toCreator, uint256 toProtocol) = l.raiseSplit();
        assertEq(pool_, 3_000 ether);
        assertEq(studio, 600 ether);
        assertEq(missions, 600 ether);
        assertEq(toCreator, 1_500 ether);
        assertEq(toProtocol, 300 ether);
        assertEq(usd.balanceOf(l.pool()), 3_000 ether, "pool = floor");
        assertEq(v.studioBudget(), 600 ether, "inference");
        (uint256 freeQ,,,) = v.budgets();
        assertEq(freeQ, 600 ether, "missions");
        assertEq(usd.balanceOf(creator) - creatorBefore, 1_500 ether, "creator");
        assertEq(usd.balanceOf(treasury) - treasuryBefore, 300 ether, "protocol");
        assertEq(usd.balanceOf(address(l)), 0, "launcher keeps nothing");
        _assertUsdInvariant(v);
    }

    /// @dev minTargetRaise() rounds the derived minimum up to a multiple of 1,000 USD (an exact multiple is kept).
    function test_minTargetRaiseRounding() public {
        assertEq(launcherFactory.rawMinTargetRaise(), 6_000 ether, "derived minimum today is an exact multiple");
        assertEq(launcherFactory.minTargetRaise(), 6_000 ether, "an exact multiple is kept");

        // The rounding the factory applies: exact multiples stay, 1 wei over goes to the next thousand.
        assertEq(launcherFactory.roundUpToStep(6_000 ether), 6_000 ether);
        assertEq(launcherFactory.roundUpToStep(6_000 ether + 1), 7_000 ether);
        assertEq(launcherFactory.roundUpToStep(5_454_545_454_545_454_545_455), 6_000 ether);
        assertEq(launcherFactory.roundUpToStep(1), 1_000 ether);

        // Below the rounded minimum reverts; at it the launch succeeds.
        uint256 fee = portal.SALT_LOCK_FEE();
        CharacterConfig memory c = _config("round-low", 5_999 ether);
        vm.startPrank(creator);
        vm.expectRevert(
            abi.encodeWithSelector(CharacterLauncherFactory.TargetBelowFloor.selector, 5_999 ether, 6_000 ether)
        );
        portal.newLauncher{value: fee}(address(launcherFactory), abi.encode(c));
        vm.stopPrank();
        (CharacterLauncher l,) = _launched("round-ok", 6_000 ether);
        assertTrue(l.launched());
    }

    /// @dev With no protocol share the derived minimum (5454.54...) is not a multiple and rounds up to 6,000; a raise
    ///      between the raw and the rounded minimum is rejected even though its pool would meet the floor.
    function test_minTargetRaiseRoundsUpNonMultiple() public {
        protocolRaiseBps = 0;
        protocolRevenueBps = 0;
        _deployFactories(address(mockVerifier));
        uint256 raw = launcherFactory.rawMinTargetRaise();
        assertEq(raw, 5_454_545_454_545_454_545_455);
        assertEq(launcherFactory.minTargetRaise(), 6_000 ether);
        assertGe(launcherFactory.poolQuoteFor(raw), launcherFactory.minPoolQuote(), "raw minimum meets the floor");
        CharacterConfig memory c = _config("raw-only", 5_500 ether);
        uint256 fee = portal.SALT_LOCK_FEE();
        vm.startPrank(creator);
        vm.expectRevert(
            abi.encodeWithSelector(CharacterLauncherFactory.TargetBelowFloor.selector, 5_500 ether, 6_000 ether)
        );
        portal.newLauncher{value: fee}(address(launcherFactory), abi.encode(c));
        vm.stopPrank();
        (CharacterLauncher l,) = _launched("rounded-ok", 6_000 ether);
        assertTrue(l.launched());
    }

    /// @dev Rounding dust of the floored slices stays in the pool.
    function test_raiseSplitDustGoesToPool() public {
        uint256 t = 6_000 ether + 7;
        (CharacterLauncher l,) = _launched("dust", t);
        (uint256 pool_, uint256 studio, uint256 missions, uint256 toCreator, uint256 toProtocol) = l.raiseSplit();
        assertEq(studio, t / 10);
        assertEq(missions, t / 10);
        assertEq(toCreator, t / 4);
        assertEq(toProtocol, t / 20);
        assertEq(pool_ + studio + missions + toCreator + toProtocol, t);
        assertEq(pool_, t - t / 10 - t / 10 - t / 4 - t / 20);
        assertGt(pool_, t / 2, "dust in the pool");
        assertEq(usd.balanceOf(l.pool()), pool_);
    }

    /// @dev Both protocol shares configured to 0 at deploy: the raise share goes to the pool, the revenue share to
    ///      missions, and the treasury never receives anything.
    function test_zeroProtocolConfiguration() public {
        protocolRaiseBps = 0;
        protocolRevenueBps = 0;
        _deployFactories(address(mockVerifier));
        assertEq(launcherFactory.poolRaiseBps(), 5500);
        assertEq(launcherFactory.rawMinTargetRaise(), 5_454_545_454_545_454_545_455, "ceil(3000 / 0.55)");
        assertEq(launcherFactory.minTargetRaise(), 6_000 ether, "rounded up to the next 1,000");

        uint256 treasuryBefore = usd.balanceOf(treasury);
        (CharacterLauncher l, MissionVault v) = _launched("zero-protocol", 6_000 ether);
        (uint256 pool_,,,, uint256 toProtocol) = l.raiseSplit();
        assertEq(toProtocol, 0);
        assertEq(pool_, 3_300 ether, "the freed 5% stays in the pool");
        assertEq(usd.balanceOf(l.pool()), 3_300 ether);

        vm.prank(trader);
        usd.transfer(address(v), 100 ether);
        v.sync();
        (uint256 freeQ,,,) = v.budgets();
        assertEq(freeQ, 600 ether + 30 ether, "missions get 30% when the protocol share is 0");
        assertEq(v.protocolClaimable(), 0);
        vm.expectRevert(MissionVault.NothingToClaim.selector);
        v.claimProtocol();
        assertEq(usd.balanceOf(treasury), treasuryBefore, "treasury untouched");
        _assertUsdInvariant(v);

        // Bounds: a protocol share above the designed maximum, or one without a treasury, is rejected at deploy.
        vm.expectRevert(CharacterLauncherFactory.BadProtocolShare.selector);
        new CharacterLauncherFactory(PORTAL, GUARDIAN, address(vaultFactory), USD, treasury, 501);
        vm.expectRevert(bytes4(keccak256("ZeroAddress()")));
        new CharacterLauncherFactory(PORTAL, GUARDIAN, address(vaultFactory), USD, address(0), 500);
        vm.expectRevert(MissionVaultFactory.BadProtocolShare.selector);
        new MissionVaultFactory(address(launcherFactory), USD, attester, address(mockVerifier), treasury, 2001);
    }

    /// @dev The Portal rule our factory mirrors: below the creation floor a launch reverts LaunchLiquidityTooLow.
    function test_floor_portalRevertsLaunchLiquidityTooLow() public {
        IPortalTypes.CreateTaxTokenParams memory p;
        p.name = "Floor";
        p.symbol = "FLR";
        p.meta = "x";
        p.totalSupply = 1_000_000_000 ether;
        p.salt = _mineSalt("portal-floor");
        p.quoteToken = USD;
        p.poolQuote = 749 ether; // floor at a 100% pool is $750
        p.poolToken = p.totalSupply;
        p.buyTaxRate = 300;
        p.sellTaxRate = 500;
        p.taxDuration = 365 days;
        p.antiFarmerDuration = 1 days;
        p.feeConfigs = new IPortalTypes.FeeConfig[](1);
        p.feeConfigs[0] = IPortalTypes.FeeConfig(IPortalTypes.FeeSlotType.DEFLATION, 10_000, "");
        Distribution memory none;
        IPortalTypes.CreatorBuyParams memory noBuy;
        vm.startPrank(stranger);
        usd.mint(stranger, 1_000 ether);
        usd.approve(PORTAL, type(uint256).max);
        try portal.launchTaxTokenV2(p, none, noBuy) {
            revert("expected LaunchLiquidityTooLow");
        } catch (bytes memory err) {
            assertEq(bytes4(err), bytes4(keccak256("LaunchLiquidityTooLow(uint256,uint256)")));
        }
        vm.stopPrank();
    }

    function test_launcherConfigValidation() public {
        uint256 fee = portal.SALT_LOCK_FEE();
        CharacterConfig memory c = _config("cfg", TARGET);

        vm.startPrank(creator);
        c.deadline = uint64(block.timestamp + 31 days);
        vm.expectRevert(abi.encodeWithSelector(CharacterLauncherFactory.BadDeadline.selector, c.deadline));
        portal.newLauncher{value: fee}(address(launcherFactory), abi.encode(c));
        c.deadline = uint64(block.timestamp + 1 days);

        c.manifestHash = bytes32(0);
        vm.expectRevert(abi.encodeWithSelector(CharacterLauncherFactory.InvalidField.selector, "manifestHash"));
        portal.newLauncher{value: fee}(address(launcherFactory), abi.encode(c));
        c.manifestHash = keccak256("m");

        c.name = "";
        vm.expectRevert(abi.encodeWithSelector(CharacterLauncherFactory.InvalidField.selector, "name"));
        portal.newLauncher{value: fee}(address(launcherFactory), abi.encode(c));
        c.name = "Bunny";

        vm.expectRevert(CharacterLauncherFactory.InvalidData.selector);
        portal.newLauncher{value: fee}(address(launcherFactory), abi.encodePacked(abi.encode(c), uint256(1)));

        vm.expectRevert(CharacterLauncher.InvalidConfig.selector);
        portal.newLauncher{value: 0}(address(launcherFactory), abi.encode(c));

        // The factory only answers the Portal.
        vm.expectRevert();
        launcherFactory.newLauncher{value: fee}(creator, abi.encode(c));
        vm.stopPrank();
    }

    function test_contributionRules() public {
        (CharacterLauncher l,) = _launched("rules", TARGET);
        vm.startPrank(carol);
        usd.approve(address(l), 1 ether);
        vm.expectRevert(CharacterLauncher.AlreadyLaunched.selector);
        l.contribute(1 ether);
        vm.stopPrank();
        vm.prank(alice);
        vm.expectRevert(CharacterLauncher.RefundUnavailable.selector);
        l.refund();

        CharacterLauncher l2 = _newLauncher(_config("zero", TARGET));
        vm.prank(alice);
        vm.expectRevert(CharacterLauncher.ZeroAmount.selector);
        l2.contribute(0);
    }

    function test_launcherDescription() public {
        CharacterLauncher l = _newLauncher(_config("desc", TARGET));
        string memory d = l.description();
        assertLt(bytes(d).length, 4096);
        console2.log(d);
        CharacterLauncher.LauncherInfo memory i = l.info();
        assertEq(i.targetRaise, TARGET);
        assertEq(i.creator, creator);
        assertEq(i.quoteToken, USD);
    }

    // ───────────────────────── Vault: joins ─────────────────────────

    function test_joinGuards() public {
        (, MissionVault v) = _launchedWithBudget("join", 1_000 ether);
        uint256 m1 = _mission(v, 100 ether, 0, 3 days);
        uint256 m2 = _mission(v, 100 ether, 0, 3 days);

        _join(v, m1, alice, 5001, "alice_x", 21);

        // same wallet twice
        XGeneralProof memory p = _proof(5002, "alice_x", 21, v.joinCode(m1, alice));
        bytes memory sig = mockVerifier.sign(p);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.AlreadyJoined.selector, m1, alice));
        v.join(m1, p, sig);

        // same X account from another wallet
        p = _proof(5003, "alice_x", 21, v.joinCode(m1, bob));
        sig = mockVerifier.sign(p);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.XAccountAlreadyJoined.selector, m1, uint128(21)));
        v.join(m1, p, sig);

        // replay: the tweet already used in m1 cannot enter m2
        p = _proof(5001, "alice_x", 21, v.joinCode(m2, alice));
        sig = mockVerifier.sign(p);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.TweetAlreadyUsed.selector, uint128(5001)));
        v.join(m2, p, sig);

        // someone else's code
        p = _proof(5004, "bob_x", 22, v.joinCode(m1, alice));
        sig = mockVerifier.sign(p);
        string memory bobCode = v.joinCode(m1, bob);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.WrongJoinCode.selector, bobCode));
        v.join(m1, p, sig);

        // tampered proof (handle changed after signing)
        p = _proof(5005, "bob_x", 22, v.joinCode(m1, bob));
        sig = mockVerifier.sign(p);
        p.xHandle = "evil";
        vm.prank(bob);
        vm.expectRevert(MissionVault.InvalidProof.selector);
        v.join(m1, p, sig);

        // after the deadline
        vm.warp(block.timestamp + 3 days);
        p = _proof(5006, "bob_x", 22, v.joinCode(m1, bob));
        sig = mockVerifier.sign(p);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.MissionEnded.selector, m1));
        v.join(m1, p, sig);

        vm.expectRevert(abi.encodeWithSelector(MissionVault.NoSuchMission.selector, 99));
        v.join(99, p, sig);
    }

    function test_joinCodeIsDeterministic() public {
        (, MissionVault v) = _launchedWithBudget("code", 0);
        bytes32 h = keccak256(abi.encode(address(v), uint256(7), alice));
        string memory expected = string.concat("osp-", _hex(uint256(h) >> 216, 10));
        assertEq(v.joinCode(7, alice), expected);
        assertTrue(keccak256(bytes(v.joinCode(7, alice))) != keccak256(bytes(v.joinCode(7, bob))));
    }

    function _hex(uint256 value, uint256 chars) internal pure returns (string memory) {
        bytes memory out = new bytes(chars);
        bytes16 sym = "0123456789abcdef";
        for (uint256 i = chars; i > 0; --i) {
            out[i - 1] = sym[value & 0xf];
            value >>= 4;
        }
        return string(out);
    }

    // ───────────────────────── Vault: missions ─────────────────────────

    function test_missionCapsAndBudgets() public {
        (, MissionVault v) = _launchedWithBudget("caps", 1_000 ether);
        uint256 cap = v.maxMissionTokenReward();
        assertEq(cap, 12_500_000 ether);

        vm.startPrank(creator);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.MissionTokenCapExceeded.selector, cap + 1, cap));
        v.createMission(0, cap + 1, uint64(block.timestamp + 1 days), "ipfs://m");
        vm.expectRevert(abi.encodeWithSelector(MissionVault.InsufficientQuoteBudget.selector, 1_601 ether, 1_600 ether));
        v.createMission(1_601 ether, 0, uint64(block.timestamp + 1 days), "ipfs://m");
        vm.expectRevert(MissionVault.EmptyReward.selector);
        v.createMission(0, 0, uint64(block.timestamp + 1 days), "ipfs://m");
        uint64 far = uint64(block.timestamp + 91 days);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.BadDeadline.selector, far));
        v.createMission(1 ether, 0, far, "ipfs://m");
        vm.expectRevert(MissionVault.BadMetadata.selector);
        v.createMission(1 ether, 0, uint64(block.timestamp + 1 days), "");

        // 20 missions at the 5% cap use the whole reserve; the 21st has no token budget left.
        for (uint256 i; i < 20; ++i) {
            v.createMission(0, cap, uint64(block.timestamp + 1 days), "ipfs://m");
        }
        vm.expectRevert(abi.encodeWithSelector(MissionVault.InsufficientTokenBudget.selector, 1, 0));
        v.createMission(0, 1, uint64(block.timestamp + 1 days), "ipfs://m");
        vm.stopPrank();
        assertEq(v.unallocatedTokens(), 0);
        assertEq(v.allocatedTokens(), 250_000_000 ether);
        assertEq(v.missionCount(), 20);
    }

    function test_settleRules() public {
        (, MissionVault v) = _launchedWithBudget("settle", 1_000 ether);
        uint256 m = _mission(v, 100 ether, 1_000 ether, 1 days);
        _join(v, m, alice, 6001, "alice_x", 31);
        _join(v, m, bob, 6002, "bob_x", 32);

        vm.prank(attester);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.MissionNotEnded.selector, m));
        v.settle(m, _one(alice), _oneU(1 ether), _oneU(0));

        vm.warp(block.timestamp + 1 days);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.NotAttester.selector, stranger));
        v.settle(m, _one(alice), _oneU(1 ether), _oneU(0));

        vm.startPrank(attester);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.NotEntrant.selector, carol));
        v.settle(m, _one(carol), _oneU(1 ether), _oneU(0));
        vm.expectRevert(MissionVault.RewardsExceeded.selector);
        v.settle(m, _one(alice), _oneU(101 ether), _oneU(0));
        vm.expectRevert(MissionVault.LengthMismatch.selector);
        v.settle(m, _one(alice), new uint256[](0), _oneU(0));
        address[] memory dup = new address[](2);
        dup[0] = alice;
        dup[1] = alice;
        uint256[] memory two = new uint256[](2);
        two[0] = 1 ether;
        two[1] = 1 ether;
        vm.expectRevert(abi.encodeWithSelector(MissionVault.DuplicateWinner.selector, alice));
        v.settle(m, dup, two, new uint256[](2));

        uint256 freeBefore = v.unallocatedQuote();
        v.settle(m, _one(alice), _oneU(60 ether), _oneU(1_000 ether));
        assertEq(v.unallocatedQuote() - freeBefore, 40 ether, "unused quote returned");
        vm.expectRevert(abi.encodeWithSelector(MissionVault.MissionNotOpen.selector, m));
        v.settle(m, _one(bob), _oneU(1 ether), _oneU(0));
        vm.stopPrank();

        (uint256 q, uint256 t, bool claimed) = v.claimable(m, alice);
        assertEq(q, 60 ether);
        assertEq(t, 1_000 ether);
        assertFalse(claimed);
        vm.prank(alice);
        v.claimReward(m);
        (,, claimed) = v.claimable(m, alice);
        assertTrue(claimed);
        _assertUsdInvariant(v);
    }

    function test_cancelRules() public {
        (, MissionVault v) = _launchedWithBudget("cancel", 1_000 ether);
        uint256 empty = _mission(v, 100 ether, 5 ether, 1 days);
        uint256 busy = _mission(v, 200 ether, 0, 1 days);
        _join(v, busy, alice, 7001, "alice_x", 41);

        vm.startPrank(creator);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.CannotCancel.selector, empty));
        v.cancelMission(empty);
        vm.warp(block.timestamp + 1 days);
        v.cancelMission(empty);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.CannotCancel.selector, busy));
        v.cancelMission(busy);
        vm.stopPrank();

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.NotCreator.selector, stranger));
        v.cancelMission(busy);

        // The attester never settled: after the grace period the creator recovers the budget.
        vm.warp(block.timestamp + 14 days);
        vm.prank(creator);
        v.cancelMission(busy);
        assertEq(v.unallocatedQuote(), 1_600 ether);
        assertEq(v.allocatedQuote(), 0);
        assertEq(v.unallocatedTokens(), 250_000_000 ether);
        assertEq(v.studioBudget(), 600 ether, "cancel never touches the studio");
        _assertUsdInvariant(v);
    }

    function test_revenuePingIsIdempotent() public {
        (, MissionVault v) = _launchedWithBudget("ping", 0);
        vm.prank(alice);
        usd.transfer(address(v), 50 ether);
        (bool ok,) = address(v).call("");
        assertTrue(ok);
        assertEq(v.unallocatedQuote(), 600 ether + 5 ether, "10% to missions (on top of the raise slice)");
        assertEq(v.studioBudget(), 600 ether + 5 ether, "10% to the studio (on top of the raise slice)");
        assertEq(v.creatorClaimable(), 30 ether, "60% to the creator");
        assertEq(v.protocolClaimable(), 10 ether, "20% to the protocol");
        (ok,) = address(v).call("");
        assertTrue(ok);
        v.sync();
        assertEq(v.unallocatedQuote(), 605 ether, "a second ping credits nothing");
        _assertUsdInvariant(v);
        assertEq(v.totalRevenue(), 50 ether);
        vm.prank(alice);
        (ok,) = address(v).call{value: 1}("");
        assertFalse(ok, "native value rejected");
    }

    // ───────────────────────── studio budget / creator share ─────────────────────────

    function test_fundStudio() public {
        (, MissionVault v) = _launchedWithBudget("fund-studio", 0);
        assertEq(v.studioBudget(), 600 ether);
        vm.startPrank(stranger);
        usd.mint(stranger, 30 ether);
        usd.approve(address(v), 30 ether);
        vm.expectEmit(true, false, false, true, address(v));
        emit MissionVault.StudioFunded(stranger, 30 ether, 630 ether);
        v.fundStudio(30 ether);
        vm.expectRevert(MissionVault.ZeroAmount.selector);
        v.fundStudio(0);
        vm.stopPrank();
        assertEq(v.studioBudget(), 630 ether);
        assertEq(v.studioFunded(), 630 ether);
        (uint256 freeQ,,,) = v.budgets();
        assertEq(freeQ, 600 ether, "fundStudio does not feed missions");
        _assertUsdInvariant(v);
    }

    function test_drawStudio() public {
        (, MissionVault v) = _launchedWithBudget("draw", 1_000 ether);
        bytes32 ref = keccak256("generation-batch-42");

        address[3] memory notOperators = [stranger, creator, GUARDIAN];
        for (uint256 i; i < 3; ++i) {
            vm.prank(notOperators[i]);
            vm.expectRevert(abi.encodeWithSelector(MissionVault.NotStudioOperator.selector, notOperators[i]));
            v.drawStudio(1 ether, ref);
        }

        vm.startPrank(attester);
        vm.expectRevert(MissionVault.ZeroAmount.selector);
        v.drawStudio(0, ref);
        // Capped by the studio budget, even though the mission budget holds 1600.
        vm.expectRevert(abi.encodeWithSelector(MissionVault.InsufficientStudioBudget.selector, 601 ether, 600 ether));
        v.drawStudio(601 ether, ref);

        uint256 before = usd.balanceOf(attester);
        vm.expectEmit(true, false, false, true, address(v));
        emit MissionVault.StudioDrawn(400 ether, ref, 400 ether);
        v.drawStudio(400 ether, ref);
        vm.expectEmit(true, false, false, true, address(v));
        emit MissionVault.StudioDrawn(200 ether, bytes32("b2"), 600 ether);
        v.drawStudio(200 ether, bytes32("b2"));
        vm.expectRevert(abi.encodeWithSelector(MissionVault.InsufficientStudioBudget.selector, 1, 0));
        v.drawStudio(1, ref);
        vm.stopPrank();

        assertEq(usd.balanceOf(attester) - before, 600 ether, "paid to the operator");
        assertEq(v.studioDrawn(), 600 ether);
        assertEq(v.studioBudget(), 0);
        assertEq(v.unallocatedQuote(), 1_600 ether, "mission budget untouched");
        _assertUsdInvariant(v);
    }

    function test_claimCreator() public {
        (, MissionVault v) = _launchedWithBudget("creator", 0);
        vm.prank(creator);
        vm.expectRevert(MissionVault.NothingToClaim.selector);
        v.claimCreator();

        vm.prank(trader);
        usd.transfer(address(v), 100 ether); // revenue, recognized lazily
        assertEq(v.creatorClaimable(), 60 ether);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.NotCreator.selector, stranger));
        v.claimCreator();

        uint256 before = usd.balanceOf(creator);
        vm.expectEmit(true, false, false, true, address(v));
        emit MissionVault.CreatorClaimed(creator, 60 ether, 60 ether);
        vm.prank(creator);
        v.claimCreator();
        assertEq(usd.balanceOf(creator) - before, 60 ether);
        assertEq(v.creatorClaimable(), 0);
        assertEq(v.creatorPaid(), 60 ether);

        // The Guardian may trigger it, but the money still goes to the creator.
        vm.prank(trader);
        usd.transfer(address(v), 20 ether);
        before = usd.balanceOf(creator);
        uint256 gBefore = usd.balanceOf(GUARDIAN);
        vm.prank(GUARDIAN);
        v.claimCreator();
        assertEq(usd.balanceOf(creator) - before, 12 ether);
        assertEq(usd.balanceOf(GUARDIAN), gBefore, "nothing to the Guardian");

        (uint256 freeQ,,,) = v.budgets();
        assertEq(freeQ, 600 ether + 12 ether, "missions got 10% of 120");
        assertEq(v.studioBudget(), 600 ether + 12 ether, "studio got 10% of 120");
        assertEq(v.protocolClaimable(), 24 ether, "protocol 20% of 120");
        _assertUsdInvariant(v);
    }

    function test_claimProtocol() public {
        (, MissionVault v) = _launchedWithBudget("protocol", 0);
        assertEq(v.protocolTreasury(), treasury);
        assertEq(v.protocolRevenueBps(), 2000);
        vm.expectRevert(MissionVault.NothingToClaim.selector);
        v.claimProtocol();

        vm.prank(trader);
        usd.transfer(address(v), 50 ether);
        assertEq(v.protocolClaimable(), 10 ether);
        uint256 before = usd.balanceOf(treasury);
        vm.expectEmit(true, false, false, true, address(v));
        emit MissionVault.ProtocolClaimed(treasury, 10 ether, 10 ether);
        vm.prank(stranger); // permissionless
        v.claimProtocol();
        assertEq(usd.balanceOf(treasury) - before, 10 ether, "paid to the treasury, not the caller");
        assertEq(usd.balanceOf(stranger), 0);
        assertEq(v.protocolClaimable(), 0);
        assertEq(v.protocolPaid(), 10 ether);
        vm.expectRevert(MissionVault.NothingToClaim.selector);
        v.claimProtocol();
        _assertUsdInvariant(v);
    }

    /// @dev Missions, studio, creator and protocol are separate buckets: none can spend another's money.
    function test_bucketsAreIsolated() public {
        (, MissionVault v) = _launchedWithBudget("isolated", 0);
        // From the raise: 600 missions, 600 studio.
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.InsufficientQuoteBudget.selector, 600 ether + 1, 600 ether));
        v.createMission(600 ether + 1, 0, uint64(block.timestamp + 1 days), "ipfs://m");

        vm.prank(trader);
        usd.transfer(address(v), 10 ether); // missions 1 / studio 1 / creator 6 / protocol 2
        vm.prank(creator);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.InsufficientQuoteBudget.selector, 601 ether + 1, 601 ether));
        v.createMission(601 ether + 1, 0, uint64(block.timestamp + 1 days), "ipfs://m");

        vm.prank(creator);
        uint256 m = v.createMission(601 ether, 0, uint64(block.timestamp + 1 days), "ipfs://m");
        // Reserved mission money cannot be drawn by the studio or claimed by the creator or the protocol.
        vm.prank(attester);
        vm.expectRevert(
            abi.encodeWithSelector(MissionVault.InsufficientStudioBudget.selector, 601 ether + 1, 601 ether)
        );
        v.drawStudio(601 ether + 1, bytes32(0));
        vm.prank(attester);
        v.drawStudio(601 ether, bytes32(0));
        vm.prank(creator);
        v.claimCreator();
        v.claimProtocol();
        assertEq(usd.balanceOf(address(v)), 601 ether, "only the reserved mission money is left");
        _assertUsdInvariant(v);

        // And the mission still pays out in full.
        _join(v, m, alice, 8001, "alice_x", 51);
        vm.warp(block.timestamp + 1 days);
        vm.prank(attester);
        v.settle(m, _one(alice), _oneU(601 ether), _oneU(0));
        vm.prank(alice);
        v.claimReward(m);
        assertEq(usd.balanceOf(address(v)), 0);
        _assertUsdInvariant(v);
    }

    function test_revenueSplitRounding() public {
        (, MissionVault v) = _launchedWithBudget("rounding", 0);
        vm.prank(trader);
        usd.transfer(address(v), 7); // studio floor(0.7)=0, creator floor(4.2)=4, protocol floor(1.4)=1, missions 2
        vm.expectEmit(false, false, false, true, address(v));
        emit MissionVault.RevenueSplit(7, 2, 0, 4, 1, 7);
        v.sync();
        assertEq(v.unallocatedQuote(), 600 ether + 2);
        assertEq(v.studioBudget(), 600 ether);
        assertEq(v.creatorClaimable(), 4);
        assertEq(v.protocolClaimable(), 1);
        _assertUsdInvariant(v);
    }

    // ───────────────────────── access control / upgrades ─────────────────────────

    function test_accessControl() public {
        (CharacterLauncher l, MissionVault v) = _launchedWithBudget("acl", 100 ether);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.NotCreator.selector, stranger));
        v.createMission(1 ether, 0, uint64(block.timestamp + 1 days), "ipfs://m");

        address token = l.token();
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(bytes4(keccak256("NotHub(address)")), stranger));
        v.initializeDistribution(token, 1, "", bytes32(0));

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(bytes4(keccak256("NotHub(address)")), stranger));
        vaultFactory.newVault(token, address(l), 0, "");

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(bytes4(keccak256("NotGuardian(address)")), stranger));
        vaultFactory.upgradeVaultImplementation(address(1));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(bytes4(keccak256("NotGuardian(address)")), stranger));
        launcherFactory.upgradeVaultImplementation(address(1));

        // Initializers are locked.
        MissionVault.InitParams memory ip;
        vm.expectRevert();
        v.initialize(ip);

        // The Guardian (the only upgrade authority) can upgrade every vault; state survives.
        MissionVault newImpl = new MissionVault();
        vm.prank(GUARDIAN);
        vaultFactory.upgradeVaultImplementation(address(newImpl));
        assertEq(vaultFactory.beaconImplementation(), address(newImpl));
        assertEq(v.unallocatedQuote(), 700 ether, "state survives the upgrade");
        // The Guardian is also accepted on creator functions (Flap low-risk convention).
        vm.prank(GUARDIAN);
        v.createMission(1 ether, 0, uint64(block.timestamp + 1 days), "ipfs://g");
    }

    // ───────────────────────── real X verifier ─────────────────────────

    /// @dev A real oracle proof for public tweet 20 ("just setting up my twttr", @jack), fetched from
    ///      POST https://verifyx.taxed.fun/prove?chain_id=97 with no credentials.
    function _realProof() internal pure returns (XGeneralProof memory p, bytes memory sig) {
        p = XGeneralProof({tweetId: 20, xHandle: "jack", xId: 12, substring: "just setting up my twttr"});
        sig =
            hex"62bee7e6919393c6f78506677c8260c03e0fb3ade4c1842bbd79b89d74e3f97774945a6fe062ffd09048a774e45aa4aa47e07204c408dc0d1dfffc1b340af9cf1c";
    }

    /// @dev Finding: the hosted oracle signs chain_id=97 proofs with 0xDE3C6ceF...0d87 (the BNB Chain mainnet
    ///      oracle key), while the testnet verifier's `oracleKey()` is 0xE93960A4...B9e5, so the testnet verifier
    ///      currently returns false for every real proof. This test pins our EIP-712 understanding (the digest of the
    ///      real proof under the testnet verifier's own domain recovers to the oracle's signer) and documents the
    ///      mismatch without failing on it. `test_realXVerifier_mainnet` checks a real proof end to end.
    function test_realXVerifier_testnetKeyMismatch() public view {
        (XGeneralProof memory p, bytes memory sig) = _realProof();
        bytes32 typeHash = keccak256("XGeneralProof(uint128 tweetId,string xHandle,uint128 xId,string substring)");
        bytes32 structHash = keccak256(
            abi.encode(typeHash, p.tweetId, keccak256(bytes(p.xHandle)), p.xId, keccak256(bytes(p.substring)))
        );
        (bool ok, bytes memory ds) = X_VERIFIER.staticcall(abi.encodeWithSignature("domainSeparator()"));
        assertTrue(ok);
        bytes32 digest = keccak256(abi.encodePacked(hex"1901", abi.decode(ds, (bytes32)), structHash));
        (bytes32 r, bytes32 s_, uint8 v_) = _split(sig);
        assertEq(ecrecover(digest, v_, r, s_), MAINNET_ORACLE_SIGNER, "oracle signs testnet proofs with this key");
        (, bytes memory key) = X_VERIFIER.staticcall(abi.encodeWithSignature("oracleKey()"));
        address onchainKey = abi.decode(key, (address));
        bool verified = IXGeneralVerifier(X_VERIFIER).verify(p, sig);
        console2.log("testnet verifier oracleKey", onchainKey);
        console2.log("testnet verify(real proof)", verified);
        assertEq(verified, onchainKey == MAINNET_ORACLE_SIGNER, "verify() follows the key check");
    }

    function test_realXVerifier_vaultRejectsForeignSubstring() public {
        (XGeneralProof memory p, bytes memory sig) = _realProof();
        // A vault wired to the real verifier rejects a valid-looking proof whose substring is not the wallet's code.
        _deployFactories(X_VERIFIER);
        (, MissionVault v) = _launchedWithBudget("real-verifier", 100 ether);
        assertEq(v.verifier(), X_VERIFIER);
        uint256 m = _mission(v, 10 ether, 0, 1 days);
        string memory code = v.joinCode(m, alice);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.WrongJoinCode.selector, code));
        v.join(m, p, sig);
    }

    address internal constant MAINNET_ORACLE_SIGNER = 0xDE3C6ceF1e75e8A7EA6eEd7bf65EE627214F0d87;

    /// @dev Real proof (chain_id=56) for the same tweet against the BNB Chain mainnet verifier: read-only fork call.
    function test_realXVerifier_mainnet() public {
        vm.createSelectFork(vm.envOr("BSC_RPC_URL", string("https://bsc-dataseed.bnbchain.org")));
        XGeneralProof memory p =
            XGeneralProof({tweetId: 20, xHandle: "jack", xId: 12, substring: "just setting up my twttr"});
        bytes memory sig =
            hex"ee60d3ab3a4f582d54666bef7e6618eef508966fdc8e49d91cd453dbafed7b4a76096c448f16d8b706b42be5c13f209bfbf3cd3198bb6a0e8f631000367481f61c";
        address mainnetVerifier = 0xcA8DBE6CAC4BFDc41226b0BaF2359fd99989b3E4;
        assertTrue(IXGeneralVerifier(mainnetVerifier).verify(p, sig), "real proof verifies");
        p.substring = "just setting up my twtt";
        assertFalse(IXGeneralVerifier(mainnetVerifier).verify(p, sig), "tampered substring fails");
    }

    function _split(bytes memory sig) internal pure returns (bytes32 r, bytes32 s_, uint8 v_) {
        assembly {
            r := mload(add(sig, 32))
            s_ := mload(add(sig, 64))
            v_ := byte(0, mload(add(sig, 96)))
        }
    }

    // ───────────────────────── trading / dispatch / routers ─────────────────────────

    function test_routersAndTaxDispatch() public {
        (CharacterLauncher l, MissionVault v) = _launched("routers", TARGET);
        address token = l.token();
        vm.warp(block.timestamp + 601);
        address[2] memory routers = [PANCAKE_V2_ROUTER, ALT_V2_ROUTER];
        for (uint256 r; r < 2; ++r) {
            vm.startPrank(trader);
            uint256 tb = IMintableERC20(token).balanceOf(trader);
            _swap(routers[r], USD, token, 100 ether);
            uint256 got = IMintableERC20(token).balanceOf(trader) - tb;
            assertGt(got, 0, "buy works");
            uint256 ub = usd.balanceOf(trader);
            _swap(routers[r], token, USD, got / 2);
            assertGt(usd.balanceOf(trader) - ub, 0, "sell works");
            vm.stopPrank();
        }

        // Does trading alone push tax to the vault, or does someone have to call dispatch()?
        _trade(token, PANCAKE_V2_ROUTER);
        address proc = IFlapTaxToken(token).taxProcessor();
        uint256 vb = usd.balanceOf(address(v));
        vm.startPrank(trader);
        for (uint256 i; i < 10; ++i) {
            _swap(PANCAKE_V2_ROUTER, USD, token, 300 ether);
            _swap(PANCAKE_V2_ROUTER, token, USD, IMintableERC20(token).balanceOf(trader) / 3);
        }
        vm.stopPrank();
        uint256 afterTrades = usd.balanceOf(address(v));
        console2.log("vault USD after liquidation + 20 more swaps, no dispatch()", afterTrades - vb);
        IFlapTaxProcessor(proc).dispatch();
        console2.log("vault USD after dispatch()", usd.balanceOf(address(v)));
        assertGt(usd.balanceOf(address(v)), 0);
        v.sync();
        _assertUsdInvariant(v);
    }

    // ───────────────────────── salt formula ─────────────────────────

    function test_saltFormulaMatchesPortal() public {
        bytes32 h = TokenAddressLib.initCodeHash(TOKEN_IMPL);
        console2.log("EIP-1167 init code hash for the token impl:");
        console2.logBytes32(h);
        (CharacterLauncher l,) = _launched("salt", TARGET);
        assertEq(l.token(), TokenAddressLib.predictToken(l.launchSalt()), "formula == the token the Portal deployed");
        assertEq(l.token(), vm.computeCreate2Address(l.launchSalt(), h, PORTAL));
    }
}
