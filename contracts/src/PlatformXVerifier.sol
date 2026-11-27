// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Ownable} from "solady/auth/Ownable.sol";
import {EIP712} from "solady/utils/EIP712.sol";
import {IXGeneralVerifier, XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";

/// @title PlatformXVerifier
/// @notice Drop-in replacement for Flap's XGeneralVerifier: the platform's server checks the tweet and signs the
///         proof; `verify` accepts it only if `signature` is an EIP-712 signature by `signer` over the proof.
///
///         Typed data:
///           domain      { name: "OSP X Verifier", version: "1", chainId, verifyingContract: address(this) }
///           primaryType XGeneralProof(uint128 tweetId,string xHandle,uint128 xId,string substring)
///
///         Stateless (no replay protection): the MissionVault guards replays per tweetId / X account / wallet.
///         `verify` never reverts: malformed signatures (length != 65, high-s, bad v) return false.
contract PlatformXVerifier is IXGeneralVerifier, EIP712, Ownable {
    bytes32 public constant XGENERAL_PROOF_TYPEHASH =
        keccak256("XGeneralProof(uint128 tweetId,string xHandle,uint128 xId,string substring)");
    /// @dev secp256k1n / 2: signatures with a larger s are malleable copies and are rejected.
    uint256 internal constant HALF_N = 0x7fffffffffffffffffffffffffffffff5d576e7357a4501ddfe92f46681b20a0;

    address public signer;

    event SignerChanged(address indexed previousSigner, address indexed newSigner);

    error ZeroAddress();

    constructor(address signer_, address owner_) {
        if (signer_ == address(0) || owner_ == address(0)) revert ZeroAddress();
        _initializeOwner(owner_);
        signer = signer_;
        emit SignerChanged(address(0), signer_);
    }

    function _domainNameAndVersion() internal pure override returns (string memory, string memory) {
        return ("OSP X Verifier", "1");
    }

    /// @notice Owner-only signer rotation (takes effect immediately).
    function setSigner(address newSigner) external onlyOwner {
        if (newSigner == address(0)) revert ZeroAddress();
        emit SignerChanged(signer, newSigner);
        signer = newSigner;
    }

    /// @notice EIP-712 struct hash of `proof`.
    function proofStructHash(XGeneralProof calldata proof) public pure returns (bytes32) {
        return keccak256(
            abi.encode(
                XGENERAL_PROOF_TYPEHASH,
                proof.tweetId,
                keccak256(bytes(proof.xHandle)),
                proof.xId,
                keccak256(bytes(proof.substring))
            )
        );
    }

    /// @notice The EIP-712 digest the signer signs for `proof`.
    function proofDigest(XGeneralProof calldata proof) public view returns (bytes32) {
        return _hashTypedData(proofStructHash(proof));
    }

    function domainSeparator() external view returns (bytes32) {
        return _domainSeparator();
    }

    /// @inheritdoc IXGeneralVerifier
    function verify(XGeneralProof calldata proof, bytes calldata signature) external view returns (bool) {
        if (signature.length != 65) return false;
        bytes32 r = bytes32(signature[0:32]);
        bytes32 s = bytes32(signature[32:64]);
        uint8 v = uint8(signature[64]);
        if (uint256(s) > HALF_N) return false;
        if (v != 27 && v != 28) return false;
        address recovered = ecrecover(proofDigest(proof), v, r, s);
        return recovered != address(0) && recovered == signer;
    }
}
