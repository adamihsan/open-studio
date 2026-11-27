// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {GraduationFloorParams, GraduationFloorResultV2, LaunchQuoteConfig} from "src/interfaces/IFlapPortalLens.sol";
import {LauncherRecord} from "src/flap/ILauncher.sol";

/// @title IFlapPortalUI
/// @notice ABI-export-only interface: the Flap Pool Launch Portal surface a web client needs. Not used on-chain.
/// @dev Event parameter names are ours (the topic hashes are what matter); argument order was checked on a fork.
interface IFlapPortalUI {
    event FlapNewLauncherCreated(address launcher, address launcherFactory, address creator, string description);
    /// @dev Field 3 is not the launch salt; its meaning is undocumented (treat as an opaque launch hash).
    event FlapDirectLaunched(address token, uint8 launchKind, address creator, bytes32 launchHash, bytes kindData);

    function newLauncher(address launcherFactory, bytes calldata data) external payable returns (address launcher);
    function getLauncher(address launcher) external view returns (LauncherRecord memory record);
    function SALT_LOCK_FEE() external view returns (uint256);
    function getLaunchVault(address token) external view returns (address vault, address vaultFactory);
    function launchQuoteConfig(uint8 kind, address quoteToken) external view returns (LaunchQuoteConfig memory);
    function graduationFloorV2(GraduationFloorParams calldata p) external view returns (GraduationFloorResultV2 memory);
    function launcherFactoryMultiplier(address factory) external view returns (bool enabled, uint16 multiplierBps);
    function featureFlags() external view returns (uint256);
    function version() external view returns (string memory);
}

/// @title IFlapTaxToken
/// @notice ABI-export-only: the views of a Flap Pool Launch tax token (`FlapDirectTaxToken`), besides ERC-20.
interface IFlapTaxToken {
    function quoteToken() external view returns (address);
    function mainPool() external view returns (address);
    function taxProcessor() external view returns (address);
    function dividendContract() external view returns (address);
    function buyTaxRate() external view returns (uint256);
    function sellTaxRate() external view returns (uint256);
    function taxRate() external view returns (uint256);
    function taxExpirationTime() external view returns (uint256);
    function antiFarmerExpirationTime() external view returns (uint256);
    function launchTime() external view returns (uint256);
    function metaURI() external view returns (string memory);
    function state() external view returns (uint8);
}

/// @title IFlapTaxProcessor
/// @notice The token's TaxProcessor. `dispatch()` is permissionless and pays the fee slots (vault included).
interface IFlapTaxProcessor {
    function dispatch() external;
    function feeQuoteBalance() external view returns (uint256);
    function marketQuoteBalance() external view returns (uint256);
    function lpQuoteBalance() external view returns (uint256);
}
