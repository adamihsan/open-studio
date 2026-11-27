// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Input of the Portal's `graduationFloorV2` lens.
struct GraduationFloorParams {
    address quoteToken;
    uint256 quotePriceUsd;
    uint256 poolQuote;
    uint256 poolToken;
    uint256 totalSupply;
    address vaultFactory;
}

/// @notice Output of the Portal's `graduationFloorV2` lens. All USD values are 18-decimal WAD.
struct GraduationFloorResultV2 {
    bool meetsFloor;
    uint256 floorUsdWad;
    uint256 quoteUsdWad;
    uint16 multiplierBps;
    bool meetsCreateFloor;
    uint256 createFloorUsdWad;
}

/// @notice Per (launchKind, quoteToken) quote registry entry.
struct LaunchQuoteConfig {
    bool enabled;
    uint256 quotePriceUsd;
}

/// @title IFlapPortalLens
/// @notice Read-only Portal views used to validate a launch before it is attempted.
interface IFlapPortalLens {
    function launchQuoteConfig(uint8 kind, address quoteToken) external view returns (LaunchQuoteConfig memory);
    function graduationFloorV2(GraduationFloorParams calldata p) external view returns (GraduationFloorResultV2 memory);
    function version() external view returns (string memory);
}
