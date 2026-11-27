// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";
import {PlatformXVerifier} from "src/PlatformXVerifier.sol";
import {CharacterLauncher} from "src/CharacterLauncher.sol";
import {MissionVault} from "src/MissionVault.sol";
import {CharacterForkBase} from "test/CharacterForkBase.sol";

/// @notice Fork journey with the vault factory wired to PlatformXVerifier: the server signs proofs off-chain.
contract PlatformVerifierJourneyForkTest is CharacterForkBase {
    uint256 internal constant SERVER_PK = 0x05E2BE2;
    PlatformXVerifier internal platform;

    function setUp() public override {
        super.setUp();
        platform = new PlatformXVerifier(vm.addr(SERVER_PK), attester);
        _deployFactories(address(platform));
    }

    function _serverSign(XGeneralProof memory p) internal view returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SERVER_PK, platform.proofDigest(p));
        return abi.encodePacked(r, s, v);
    }

    function test_platformSignedJoin() public {
        (CharacterLauncher l, MissionVault v) = _launched("platform", 6_000 ether);
        assertEq(v.verifier(), address(platform));
        vm.startPrank(creator);
        usd.approve(address(v), 500 ether);
        v.fund(500 ether);
        uint256 m = v.createMission(300 ether, 1_000_000 ether, uint64(block.timestamp + 2 days), "ipfs://m");
        vm.stopPrank();

        // Server verified alice's tweet containing her code and signed the proof.
        XGeneralProof memory pa =
            XGeneralProof({tweetId: 9001, xHandle: "alice_x", xId: 77, substring: v.joinCode(m, alice)});
        bytes memory sigA = _serverSign(pa);

        // Bob cannot reuse alice's signed proof: its substring is alice's code, not bob's.
        string memory bobCode = v.joinCode(m, bob);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(MissionVault.WrongJoinCode.selector, bobCode));
        v.join(m, pa, sigA);

        // Bob swaps in his own code but keeps alice's signature: the signature no longer matches.
        XGeneralProof memory forged =
            XGeneralProof({tweetId: pa.tweetId, xHandle: pa.xHandle, xId: pa.xId, substring: bobCode});
        vm.prank(bob);
        vm.expectRevert(MissionVault.InvalidProof.selector);
        v.join(m, forged, sigA);

        // A signature by someone other than the server is rejected.
        (uint8 v_, bytes32 r, bytes32 s) = vm.sign(0xBAD5, platform.proofDigest(forged));
        vm.prank(bob);
        vm.expectRevert(MissionVault.InvalidProof.selector);
        v.join(m, forged, abi.encodePacked(r, s, v_));

        vm.prank(alice);
        v.join(m, pa, sigA);
        assertTrue(v.hasJoined(m, alice));

        // Settle and claim to close the loop.
        vm.warp(block.timestamp + 2 days);
        address[] memory w = new address[](1);
        w[0] = alice;
        uint256[] memory q = new uint256[](1);
        q[0] = 300 ether;
        uint256[] memory t = new uint256[](1);
        t[0] = 1_000_000 ether;
        vm.prank(attester);
        v.settle(m, w, q, t);
        uint256 before = usd.balanceOf(alice);
        vm.prank(alice);
        v.claimReward(m);
        assertEq(usd.balanceOf(alice) - before, 300 ether);
        assertTrue(l.launched());
    }
}
