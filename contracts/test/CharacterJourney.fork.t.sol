// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Vm, console2} from "forge-std/Test.sol";
import {LibClone} from "solady/utils/LibClone.sol";
import {ITokenDockRouter} from "src/flap/ILaunchVaultSpec.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {IMintableERC20, IUniswapV2Pair} from "src/interfaces/IExternal.sol";
import {IFlapTaxToken, IFlapTaxProcessor} from "src/interfaces/IFlapPortalUI.sol";
import {CharacterLauncher, CharacterConfig} from "src/CharacterLauncher.sol";
import {MissionVault} from "src/MissionVault.sol";
import {TokenAddressLib} from "src/TokenAddressLib.sol";
import {CharacterForkBase} from "test/CharacterForkBase.sol";

/// @notice The whole product journey on a BSC-testnet fork, with no admin pranks.
contract CharacterJourneyForkTest is CharacterForkBase {
    bytes32 internal constant LAUNCHER_CREATED_TOPIC =
        keccak256("FlapNewLauncherCreated(address,address,address,string)");
    bytes32 internal constant DIRECT_LAUNCHED_TOPIC =
        keccak256("FlapDirectLaunched(address,uint8,address,bytes32,bytes)");

    CharacterLauncher internal jl;
    MissionVault internal jv;
    address internal jtoken;
    uint256 internal jrevenue; // mission share of the tax revenue

    function test_fullJourney() public {
        _stageLaunch();
        _stageTrade();
        _stageMission();
        _stageSettle();
    }

    function _stageLaunch() internal {
        uint256 target = 6_000 ether;
        CharacterConfig memory c = _config("journey", target);

        // ── 1. creator creates the Launcher through the Portal ──
        vm.recordLogs();
        CharacterLauncher l = _newLauncher(c);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(portal.getLauncher(address(l)).launcherFactory, address(launcherFactory), "Portal recorded it");
        assertEq(l.creator(), creator);
        assertEq(l.manifestHash(), c.manifestHash);
        assertEq(l.manifestURI(), c.manifestURI);
        assertEq(uint8(l.status()), uint8(CharacterLauncher.Status.Funding));
        assertEq(launcherFactory.predictLauncher(c.salt), address(l), "predictLauncher");
        bool sawPortalEvent;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == PORTAL && logs[i].topics[0] == LAUNCHER_CREATED_TOPIC) {
                (address a1, address a2, address a3, string memory d) =
                    abi.decode(logs[i].data, (address, address, address, string));
                assertEq(a1, address(l), "event arg0 = launcher");
                assertEq(a2, address(launcherFactory), "event arg1 = launcher factory");
                assertEq(a3, creator, "event arg2 = creator");
                assertEq(d, l.description(), "description folded into the event");
                sawPortalEvent = true;
            }
        }
        assertTrue(sawPortalEvent, "FlapNewLauncherCreated");

        // ── 2. backers contribute; the excess of the last one is never pulled ──
        assertEq(_contribute(l, alice, 2_400 ether), 2_400 ether);
        uint256 bobBefore = usd.balanceOf(bob);
        uint256 creatorUsdBefore = usd.balanceOf(creator);
        uint256 treasuryBefore = usd.balanceOf(treasury);
        vm.recordLogs();
        assertEq(_contribute(l, bob, 5_000 ether), 3_600 ether, "only the missing 3600 is accepted");
        logs = vm.getRecordedLogs();
        assertEq(bobBefore - usd.balanceOf(bob), 3_600 ether, "bob paid only 3600");
        assertEq(usd.allowance(bob, address(l)), 1_400 ether, "unused allowance left");
        assertEq(usd.balanceOf(creator) - creatorUsdBefore, 1_500 ether, "25% of the raise paid to the creator");
        assertEq(usd.balanceOf(treasury) - treasuryBefore, 300 ether, "5% of the raise paid to the treasury");

        _checkLaunched(l, c, target);
        address token = l.token();
        MissionVault v = MissionVault(payable(l.vault()));
        _assertDirectLaunched(logs, token, l.launchSalt());
        console2.log("buyTax", IFlapTaxToken(token).buyTaxRate(), "sellTax", IFlapTaxToken(token).sellTaxRate());
        console2.log(
            "taxExpiration - launch", IFlapTaxToken(token).taxExpirationTime() - IFlapTaxToken(token).launchTime()
        );
        jl = l;
        jv = v;
        jtoken = token;
    }

    function _checkLaunched(CharacterLauncher l, CharacterConfig memory c, uint256 target) internal view {
        // ── 3. launched in the same tx ──
        assertTrue(l.launched());
        assertEq(uint8(l.status()), uint8(CharacterLauncher.Status.Launched));
        address token = l.token();
        address pool = l.pool();
        MissionVault v = MissionVault(payable(l.vault()));
        assertEq(uint16(uint160(token)), 0x7777, "token ends in 7777");
        assertEq(token, TokenAddressLib.predictToken(c.salt), "our CREATE2 formula = the Portal's token");
        (address pv, address pvf) = portal.getLaunchVault(token);
        assertEq(pv, address(v));
        assertEq(pvf, address(vaultFactory));
        assertEq(vaultFactory.vaultOf(token), address(v));
        assertEq(v.creator(), creator, "the vault knows the real creator");
        assertEq(v.launcher(), address(l));
        assertEq(IFlapTaxToken(token).mainPool(), pool, "token main pool");
        assertEq(IFlapTaxToken(token).quoteToken(), USD);
        assertEq(IUniswapV2Pair(pool).factory(), PANCAKE_V2_FACTORY, "pool lives on PancakeSwap V2 testnet");
        assertEq(usd.balanceOf(pool), 3_000 ether, "pool seeded with 50% of the raise");
        assertEq(l.poolQuoteAmount(), 3_000 ether);
        assertEq(v.studioBudget(), 600 ether, "10% of the raise in the studio budget");
        assertEq(v.studioFunded(), 600 ether);
        (uint256 fq0,,,) = v.budgets();
        assertEq(fq0, 600 ether, "10% of the raise in the mission budget");
        assertEq(v.creatorClaimable(), 0);
        assertEq(v.protocolClaimable(), 0);
        _assertUsdInvariant(v);
        assertEq(IMintableERC20(token).balanceOf(pool), 250_000_000 ether, "pool seeded with 25%");
        assertEq(IMintableERC20(token).balanceOf(address(l)), 500_000_000 ether, "launcher holds the backer 50%");
        assertEq(v.dockedTokens(), 250_000_000 ether, "25% docked");
        // Backers pay the opening pool price: R / 500M == 0.5R / 250M.
        assertEq(
            usd.balanceOf(pool) * l.BACKER_TOKENS(),
            target * IMintableERC20(token).balanceOf(pool),
            "backer cost per token == opening pool price"
        );
        ITokenDockRouter router = ITokenDockRouter(LaunchVaultAddresses.tokenDockRouter());
        console2.log("dock used", router.dockFor(address(v), token));
        (,, uint256 freeTokens,) = v.budgets();
        assertEq(freeTokens, 250_000_000 ether);
        assertEq(usd.balanceOf(address(l)), 0, "launcher spent the raise");
        assertEq(IMintableERC20(token).totalSupply(), 1_000_000_000 ether);
    }

    function _assertDirectLaunched(Vm.Log[] memory logs, address token, bytes32) internal view {
        bool saw;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter == PORTAL && logs[i].topics[0] == DIRECT_LAUNCHED_TOPIC) {
                (address t,, address cr,,) = abi.decode(logs[i].data, (address, uint8, address, bytes32, bytes));
                assertEq(t, token);
                assertEq(cr, creator, "FlapDirectLaunched shows the user");
                saw = true;
            }
        }
        assertTrue(saw, "FlapDirectLaunched");
    }

    function _stageTrade() internal {
        CharacterLauncher l = jl;
        MissionVault v = jv;
        address token = jtoken;

        // ── 4. backer claims ──
        vm.prank(alice);
        l.claim();
        vm.prank(bob);
        l.claim();
        assertEq(IMintableERC20(token).balanceOf(alice), 200_000_000 ether, "alice 40% of 50%");
        assertEq(IMintableERC20(token).balanceOf(bob), 300_000_000 ether, "bob 60% of 50%");
        vm.prank(alice);
        vm.expectRevert(CharacterLauncher.NothingToClaim.selector);
        l.claim();

        // ── 5. trading generates tax; dispatch pays the vault ──
        _trade(token, PANCAKE_V2_ROUTER);
        uint256 beforeDispatch = usd.balanceOf(address(v));
        console2.log("vault USD before explicit dispatch", beforeDispatch);
        IFlapTaxProcessor(IFlapTaxToken(token).taxProcessor()).dispatch();
        uint256 revenue = usd.balanceOf(address(v)) - beforeDispatch;
        console2.log("vault tax revenue after dispatch", revenue);
        assertGt(revenue, 0, "the VAULT slot paid the vault");
        uint256 studioShare = revenue * 1000 / 10_000;
        uint256 creatorShare = revenue * 6000 / 10_000;
        uint256 protocolShare = revenue * 2000 / 10_000;
        uint256 missionShare = revenue - studioShare - creatorShare - protocolShare;
        (uint256 freeQuote,,,) = v.budgets();
        assertEq(freeQuote, 600 ether + missionShare, "budgets() shows the pending mission share");
        assertEq(v.studioBudget(), 600 ether + studioShare, "pending studio share");
        assertEq(v.creatorClaimable(), creatorShare, "pending creator share");
        assertEq(v.protocolClaimable(), protocolShare, "pending protocol share");
        _assertUsdInvariant(v);
        v.sync();
        assertEq(v.unallocatedQuote(), 600 ether + missionShare, "10% (+dust) to missions");
        assertEq(v.studioBudget(), 600 ether + studioShare, "10% to the studio");
        assertEq(v.creatorClaimable(), creatorShare, "60% to the creator");
        assertEq(v.protocolClaimable(), protocolShare, "20% to the protocol");
        assertEq(v.totalRevenue(), revenue);
        _assertUsdInvariant(v);

        // ── 6. platform pushes creator earnings via fund() ──
        vm.startPrank(creator);
        usd.approve(address(v), 1_000 ether);
        v.fund(1_000 ether);
        vm.stopPrank();
        assertEq(v.unallocatedQuote(), 600 ether + missionShare + 1_000 ether, "fund() is 100% missions");
        assertEq(v.studioBudget(), 600 ether + studioShare, "fund() does not touch the studio");
        _assertUsdInvariant(v);

        // ── 6b. creator claims its share; the platform operator draws the studio budget ──
        uint256 cBefore = usd.balanceOf(creator);
        vm.prank(creator);
        v.claimCreator();
        assertEq(usd.balanceOf(creator) - cBefore, creatorShare);
        uint256 opBefore = usd.balanceOf(attester);
        vm.prank(attester);
        v.drawStudio(150 ether, keccak256("batch-1"));
        assertEq(usd.balanceOf(attester) - opBefore, 150 ether);
        assertEq(v.studioBudget(), 450 ether + studioShare);
        assertEq(v.studioDrawn(), 150 ether);
        uint256 tBefore = usd.balanceOf(treasury);
        vm.prank(stranger); // permissionless, always pays the treasury
        v.claimProtocol();
        assertEq(usd.balanceOf(treasury) - tBefore, protocolShare);
        assertEq(v.protocolPaid(), protocolShare);
        _assertUsdInvariant(v);
        jrevenue = 600 ether + missionShare;
    }

    function _stageMission() internal {
        MissionVault v = jv;
        uint256 revenue = jrevenue;

        // ── 7. creator opens a mission ──
        uint256 rq = 600 ether;
        uint256 rt = 12_500_000 ether; // exactly the 5% cap of the 250M reserve
        assertEq(v.maxMissionTokenReward(), rt);
        vm.prank(creator);
        uint256 mId = v.createMission(rq, rt, uint64(block.timestamp + 3 days), "ipfs://mission-1");
        assertEq(mId, 1);
        (uint256 fq, uint256 aq, uint256 ft, uint256 at) = v.budgets();
        assertEq(aq, rq);
        assertEq(at, rt);
        assertEq(fq, revenue + 1_000 ether - rq);
        _assertUsdInvariant(v);
        assertEq(ft, 250_000_000 ether - rt);

        // ── 8. participants join with X proofs ──
        string memory code = v.joinCode(mId, alice);
        assertEq(bytes(code).length, 14, "osp- + 10 hex chars");
        console2.log("alice join code", code);
        _join(v, mId, alice, 1001, "alice_x", 11);
        _join(v, mId, bob, 1002, "bob_x", 12);
        _join(v, mId, carol, 1003, "carol_x", 13);
        assertEq(v.getMission(mId).entrantCount, 3);
        MissionVault.Entrant[] memory es = v.getEntrants(mId, 0, 10);
        assertEq(es.length, 3);
        assertEq(es[1].account, bob);
        assertEq(es[1].xHandle, "bob_x");
        assertEq(es[1].tweetId, 1002);
    }

    function _stageSettle() internal {
        MissionVault v = jv;
        address token = jtoken;
        uint256 revenue = jrevenue;
        uint256 mId = 1;
        uint256 fq;
        uint256 aq;
        uint256 ft;
        uint256 at;
        // ── 9. attester settles after the deadline ──
        vm.warp(block.timestamp + 3 days);
        address[] memory w = new address[](2);
        w[0] = alice;
        w[1] = bob;
        uint256[] memory qa = new uint256[](2);
        qa[0] = 400 ether;
        qa[1] = 100 ether;
        uint256[] memory ta = new uint256[](2);
        ta[0] = 10_000_000 ether;
        ta[1] = 2_000_000 ether;
        vm.prank(attester);
        v.settle(mId, w, qa, ta);
        assertEq(uint8(v.getMission(mId).status), uint8(MissionVault.MissionStatus.Settled));
        (fq, aq, ft, at) = v.budgets();
        assertEq(aq, 500 ether, "only owed rewards stay reserved");
        assertEq(at, 12_000_000 ether);
        assertEq(fq, revenue + 1_000 ether - 500 ether, "100 USD returned");
        _assertUsdInvariant(v);
        assertEq(ft, 250_000_000 ether - 12_000_000 ether, "500k tokens returned");

        // ── 10. winners claim ──
        uint256 aUsd = usd.balanceOf(alice);
        uint256 aTok = IMintableERC20(token).balanceOf(alice);
        vm.prank(alice);
        v.claimReward(mId);
        assertEq(usd.balanceOf(alice) - aUsd, 400 ether);
        assertEq(IMintableERC20(token).balanceOf(alice) - aTok, 10_000_000 ether, "tokens out of the dock");
        vm.prank(bob);
        v.claimReward(mId);
        vm.prank(carol);
        vm.expectRevert(MissionVault.NothingToClaim.selector);
        v.claimReward(mId);
        vm.prank(alice);
        vm.expectRevert(MissionVault.NothingToClaim.selector);
        v.claimReward(mId);

        assertEq(v.dockedTokens(), 238_000_000 ether, "dock = unallocated + allocated");
        assertEq(usd.balanceOf(address(v)), v.accountedQuote(), "baseline == balance");
        _assertUsdInvariant(v);
    }
}
