// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Proof produced by Flap's X oracle (`POST https://verifyx.taxed.fun/prove?chain_id=97`).
/// @dev Field order and types match the deployed XGeneralVerifier. `xHandle` must be lowercase; the substring match
///      performed by the oracle is case-sensitive and the substring is at most 200 bytes.
struct XGeneralProof {
    uint128 tweetId;
    string xHandle;
    uint128 xId;
    string substring;
}

/// @title IXGeneralVerifier
/// @notice Flap X General Verifier: a stateless EIP-712 check of the oracle's signature. No replay protection.
interface IXGeneralVerifier {
    function verify(XGeneralProof calldata proof, bytes calldata signature) external view returns (bool);
}
