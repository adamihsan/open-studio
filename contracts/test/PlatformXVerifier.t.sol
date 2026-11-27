// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {Ownable} from "solady/auth/Ownable.sol";
import {XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";
import {PlatformXVerifier} from "src/PlatformXVerifier.sol";

/// @notice Unit tests (no fork) for the platform-signed X verifier.
contract PlatformXVerifierTest is Test {
    uint256 internal constant SIGNER_PK = 0xA11CE;
    uint256 internal constant OTHER_PK = 0xB0B;
    address internal owner = address(0x0A11);
    PlatformXVerifier internal verifier;

    bytes32 internal constant TYPEHASH =
        keccak256("XGeneralProof(uint128 tweetId,string xHandle,uint128 xId,string substring)");

    function setUp() public {
        verifier = new PlatformXVerifier(vm.addr(SIGNER_PK), owner);
    }

    function _proof() internal pure returns (XGeneralProof memory) {
        return
            XGeneralProof({
                tweetId: 1234567890123456789, xHandle: "osp_fan", xId: 987654321, substring: "osp-0123456789"
            });
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }

    /// @dev Independent digest: EIP-712 by hand, for an arbitrary domain.
    function _digest(XGeneralProof memory p, uint256 chainId, address verifyingContract)
        internal
        pure
        returns (bytes32)
    {
        bytes32 domainSep = keccak256(
            abi.encode(
                keccak256("EIP712Domain(string name,string version,uint256 chainId,address verifyingContract)"),
                keccak256("OSP X Verifier"),
                keccak256("1"),
                chainId,
                verifyingContract
            )
        );
        bytes32 structHash = keccak256(
            abi.encode(TYPEHASH, p.tweetId, keccak256(bytes(p.xHandle)), p.xId, keccak256(bytes(p.substring)))
        );
        return keccak256(abi.encodePacked(hex"1901", domainSep, structHash));
    }

    function test_validSignatureAccepted() public view {
        XGeneralProof memory p = _proof();
        bytes32 d = _digest(p, block.chainid, address(verifier));
        assertEq(verifier.proofDigest(p), d, "contract digest == hand-rolled EIP-712");
        assertTrue(verifier.verify(p, _sign(SIGNER_PK, d)));
    }

    function test_wrongSignerRejected() public view {
        XGeneralProof memory p = _proof();
        assertFalse(verifier.verify(p, _sign(OTHER_PK, verifier.proofDigest(p))));
    }

    function test_tamperedFieldsRejected() public view {
        XGeneralProof memory p = _proof();
        bytes memory sig = _sign(SIGNER_PK, verifier.proofDigest(p));
        XGeneralProof memory q = _proof();
        q.tweetId += 1;
        assertFalse(verifier.verify(q, sig), "tweetId");
        q = _proof();
        q.xHandle = "osp_fam";
        assertFalse(verifier.verify(q, sig), "xHandle");
        q = _proof();
        q.xId += 1;
        assertFalse(verifier.verify(q, sig), "xId");
        q = _proof();
        q.substring = "osp-0123456788";
        assertFalse(verifier.verify(q, sig), "substring");
    }

    function test_wrongDomainRejected() public {
        XGeneralProof memory p = _proof();
        // Signed for another chain.
        assertFalse(verifier.verify(p, _sign(SIGNER_PK, _digest(p, block.chainid + 1, address(verifier)))));
        // Signed for another verifier contract (same signer).
        PlatformXVerifier other = new PlatformXVerifier(vm.addr(SIGNER_PK), owner);
        assertFalse(verifier.verify(p, _sign(SIGNER_PK, other.proofDigest(p))));
        assertTrue(other.verify(p, _sign(SIGNER_PK, other.proofDigest(p))));
        // The domain follows the chain id (no stale cached separator).
        bytes memory sig = _sign(SIGNER_PK, verifier.proofDigest(p));
        vm.chainId(block.chainid + 7);
        assertFalse(verifier.verify(p, sig));
    }

    function test_garbageNeverReverts() public view {
        XGeneralProof memory p = _proof();
        bytes memory good = _sign(SIGNER_PK, verifier.proofDigest(p));
        assertFalse(verifier.verify(p, ""));
        assertFalse(verifier.verify(p, hex"deadbeef"));
        assertFalse(verifier.verify(p, new bytes(65)), "all zero");
        assertFalse(verifier.verify(p, abi.encodePacked(good, uint8(0))), "66 bytes");
        // 64-byte compact (EIP-2098) form is not accepted.
        bytes memory compact = new bytes(64);
        for (uint256 i; i < 64; ++i) compact[i] = good[i];
        assertFalse(verifier.verify(p, compact));
        // bad v
        bytes memory badV = abi.encodePacked(good);
        badV[64] = bytes1(uint8(29));
        assertFalse(verifier.verify(p, badV));
        // malleable high-s twin of a valid signature
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(SIGNER_PK, verifier.proofDigest(p));
        uint256 n = 0xfffffffffffffffffffffffffffffffebaaedce6af48a03bbfd25e8cd0364141;
        bytes memory highS = abi.encodePacked(r, bytes32(n - uint256(s)), v == 27 ? uint8(28) : uint8(27));
        assertFalse(verifier.verify(p, highS));
        // random bytes
        assertFalse(verifier.verify(p, abi.encodePacked(keccak256("a"), keccak256("b"), uint8(27))));
    }

    function test_signerRotation() public {
        XGeneralProof memory p = _proof();
        bytes memory oldSig = _sign(SIGNER_PK, verifier.proofDigest(p));
        vm.prank(address(0xBAD));
        vm.expectRevert(Ownable.Unauthorized.selector);
        verifier.setSigner(vm.addr(OTHER_PK));

        vm.expectEmit(true, true, false, false, address(verifier));
        emit PlatformXVerifier.SignerChanged(vm.addr(SIGNER_PK), vm.addr(OTHER_PK));
        vm.prank(owner);
        verifier.setSigner(vm.addr(OTHER_PK));
        assertEq(verifier.signer(), vm.addr(OTHER_PK));
        assertFalse(verifier.verify(p, oldSig), "old signer no longer accepted");
        assertTrue(verifier.verify(p, _sign(OTHER_PK, verifier.proofDigest(p))));

        vm.prank(owner);
        vm.expectRevert(PlatformXVerifier.ZeroAddress.selector);
        verifier.setSigner(address(0));
    }

    /// @dev Expected values computed off-chain with viem 2.x (`hashTypedData` / `signTypedData`, the same typed data the
    ///      generated `platformXVerifierTypes` / `platformXVerifierDomain` export) for chainId 97 and verifyingContract
    ///      0x1234567890123456789012345678901234567890; signer = anvil test key #3.
    function test_digestMatchesViem() public {
        vm.chainId(97);
        address at = 0x1234567890123456789012345678901234567890;
        address viemSigner = 0x90F79bf6EB2c4f870365E785982E1f101E93b906;
        deployCodeTo("PlatformXVerifier.sol:PlatformXVerifier", abi.encode(viemSigner, owner), at);
        PlatformXVerifier v = PlatformXVerifier(at);
        XGeneralProof memory p = _proof();
        assertEq(v.proofDigest(p), 0x3d810190e3b5e2815ec056a0afb8f527dc8dca224c6245610f6628b04bd452c6, "viem digest");
        bytes memory viemSig =
            hex"9b1c89b4fa7adc9bf1d095fb455927af87572d742c444a683bee19db2121df7116460fe7e8a32a4f2ec86bb3229dd2575a0c96cbc050f6763f1e3818cb9835231b";
        assertTrue(v.verify(p, viemSig), "viem signTypedData signature verifies");
    }
}
