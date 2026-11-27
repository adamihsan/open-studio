// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title TokenAddressLib
/// @notice The exact formula a client uses to predict (and vanity-mine) a Flap Pool Launch token address.
///
///         token = CREATE2(deployer = Portal, salt = launch salt (raw, not re-hashed),
///                         initCodeHash = keccak256(EIP-1167 minimal proxy init code for TOKEN_IMPL))
///               = address(uint160(uint256(keccak256(0xff ++ PORTAL ++ salt ++ INIT_CODE_HASH))))
///
///         EIP-1167 init code (55 bytes) = 0x3d602d80600a3d3981f3363d3d373d3d3d363d73 ++ TOKEN_IMPL ++
///                                         0x5af43d82803e903d91602b57fd5bf3
///         A valid salt makes the low 2 bytes of the address 0x7777 (~65,536 tries on average).
library TokenAddressLib {
    address internal constant PORTAL = 0x000042108465206185A077Edc3F3fd2b49060000;
    address internal constant TOKEN_IMPL = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;

    function initCode(address impl) internal pure returns (bytes memory) {
        return
            abi.encodePacked(hex"3d602d80600a3d3981f3363d3d373d3d3d363d73", impl, hex"5af43d82803e903d91602b57fd5bf3");
    }

    function initCodeHash(address impl) internal pure returns (bytes32) {
        return keccak256(initCode(impl));
    }

    function predict(address deployer, address impl, bytes32 salt) internal pure returns (address) {
        return address(uint160(uint256(keccak256(abi.encodePacked(bytes1(0xff), deployer, salt, initCodeHash(impl))))));
    }

    function predictToken(bytes32 salt) internal pure returns (address) {
        return predict(PORTAL, TOKEN_IMPL, salt);
    }

    function isValidTokenAddress(address token) internal pure returns (bool) {
        return uint16(uint160(token)) == 0x7777;
    }
}
