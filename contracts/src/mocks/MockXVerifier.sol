// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IXGeneralVerifier, XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";

/// @title MockXVerifier
/// @notice LOCAL DEVELOPMENT ONLY. Accepts ANY proof and signature, so the mission join flow can be exercised on a
///         local anvil fork without real tweets. Never deploy it to a public network: `Deploy.s.sol` only uses it
///         when `USE_MOCK_X_VERIFIER=true` and refuses to do so for the `testnet` deployment name.
contract MockXVerifier is IXGeneralVerifier {
    bool public constant IS_MOCK_ACCEPTS_ANY_PROOF = true;

    function verify(XGeneralProof calldata, bytes calldata) external pure returns (bool) {
        return true;
    }
}
