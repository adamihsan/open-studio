// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {LibClone} from "solady/utils/LibClone.sol";
import {UpgradeableBeacon} from "solady/utils/UpgradeableBeacon.sol";
import {IPortal, IPortalTypes} from "src/flap/IPortal.sol";
import {DirectLaunchVaultFactoryBase} from "src/flap/DirectLaunchVaultFactoryBase.sol";
import {Distribution, DistributionTarget} from "src/flap/Distribution.sol";
import {VaultDataSchema, FieldDescriptor, FactoryPolicy} from "src/flap/IVaultSchemas.sol";
import {MissionVault} from "src/MissionVault.sol";
import {CharacterEconomics as E} from "src/CharacterEconomics.sol";

/// @notice The slice of `CharacterLauncher` the factory reads.
interface ICharacterLauncherView {
    function creator() external view returns (address);
    function launching() external view returns (bool);
}

/// @title MissionVaultFactory
/// @notice Vault factory paired with `CharacterLauncherFactory`. It only serves Launchers created by that factory.
///
///         `newVault` checks, before deploying anything:
///           1. caller is the Portal (`onlyHub`) and the common launch checks pass (`_validateLaunch`);
///           2. the launch caller is a Launcher the Portal recorded for `launcherFactory`, and it is mid-launch;
///           3. `vaultData` is exactly `abi.encode(address launcher)` naming that caller;
///           4. quote is this factory's `quoteToken`;
///           5. the supply split is the fixed one: `poolToken` = 25%, `Distribution{target: VAULT, amount: 75%}`.
///         The real creator is read from the Launcher (the launch caller is the Launcher, not the user).
///
///         Upgrades: Guardian only, through the beacon. The attester and verifier are immutable.
contract MissionVaultFactory is DirectLaunchVaultFactoryBase {
    address public immutable beacon;
    address public immutable launcherFactory;
    address public immutable quoteToken;
    /// @notice Platform signer that settles missions in every vault of this factory.
    address public immutable attester;
    /// @notice X verifier every vault uses (Flap's XGeneralVerifier on testnet/mainnet; a mock for local dev).
    address public immutable verifier;
    /// @notice Receives the protocol share of vault revenue (may be zero only when `protocolRevenueBps == 0`).
    address public immutable protocolTreasury;
    /// @notice Protocol share of vault revenue in bps, fixed at deploy (0..2000; 0 = all to missions).
    uint256 public immutable protocolRevenueBps;

    mapping(address token => address vault) public vaultOf;

    error NotFromLauncherFactory(address launcher);
    error VaultDataLauncherMismatch(address expected, address got);
    error LauncherNotLaunching(address launcher);
    error WrongDistributionTarget(DistributionTarget got);
    error WrongSupplySplit();

    event MissionVaultCreated(address indexed vault, address indexed token, address indexed launcher, address creator);
    event FlapVaultImplementationUpgraded(address implementation);

    error BadProtocolShare();

    constructor(
        address launcherFactory_,
        address quoteToken_,
        address attester_,
        address verifier_,
        address protocolTreasury_,
        uint256 protocolRevenueBps_
    ) {
        if (
            launcherFactory_ == address(0) || quoteToken_ == address(0) || attester_ == address(0)
                || verifier_ == address(0)
        ) revert ZeroAddress();
        launcherFactory = launcherFactory_;
        quoteToken = quoteToken_;
        attester = attester_;
        verifier = verifier_;
        if (protocolRevenueBps_ > E.MAX_PROTOCOL_REVENUE_BPS) revert BadProtocolShare();
        if (protocolRevenueBps_ != 0 && protocolTreasury_ == address(0)) revert ZeroAddress();
        protocolTreasury = protocolTreasury_;
        protocolRevenueBps = protocolRevenueBps_;
        beacon = address(new UpgradeableBeacon(address(this), address(new MissionVault())));
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function newVault(address token, address creator, uint8 launchKind, bytes calldata launchParams)
        external
        override
        onlyHub
        returns (address vault)
    {
        (IPortalTypes.CreateTaxTokenParams memory p, Distribution memory d, bytes memory vaultData) =
            _validateLaunch(token, creator, launchKind, launchParams);

        if (IPortal(_getHub()).getLauncher(creator).launcherFactory != launcherFactory) {
            revert NotFromLauncherFactory(creator);
        }
        if (vaultData.length != 32) revert InvalidVaultData();
        address named = abi.decode(vaultData, (address));
        if (named != creator) revert VaultDataLauncherMismatch(creator, named);
        ICharacterLauncherView l = ICharacterLauncherView(creator);
        if (!l.launching()) revert LauncherNotLaunching(creator);

        if (d.target != DistributionTarget.VAULT) revert WrongDistributionTarget(d.target);
        if (
            p.totalSupply != E.TOTAL_SUPPLY || p.poolToken != E.POOL_TOKEN || d.amount != E.DISTRIBUTED_TOKEN
                || p.poolToken + d.amount != p.totalSupply
        ) revert WrongSupplySplit();

        address realCreator = l.creator();
        vault = LibClone.deployDeterministicERC1967BeaconProxy(beacon, bytes32(uint256(uint160(token))));
        MissionVault(payable(vault))
            .initialize(
                MissionVault.InitParams({
                    taxToken: token,
                    quoteToken: p.quoteToken,
                    launcher: creator,
                    creator: realCreator,
                    attester: attester,
                    verifier: verifier,
                    backerAmount: E.BACKER_TOKENS,
                    reserveAmount: E.MISSION_RESERVE,
                    protocolTreasury: protocolTreasury,
                    protocolRevenueBps: protocolRevenueBps
                })
            );
        vaultOf[token] = vault;
        emit MissionVaultCreated(vault, token, creator, realCreator);
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function isQuoteTokenSupported(address quote) public view override returns (bool) {
        return quote == quoteToken;
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function factorySpecVersion() public pure override returns (string memory) {
        return "pl-v1";
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function vaultDataSchema() public pure override returns (VaultDataSchema memory schema) {
        schema.description =
            "Mission vault for a CharacterLauncher launch: holds the VAULT share of the tax and the 25% mission reserve. Set by the launcher, not by hand.";
        schema.fields = new FieldDescriptor[](1);
        schema.fields[0] = FieldDescriptor("launcher", "address", "The CharacterLauncher that is launching", 0);
    }

    /// @inheritdoc DirectLaunchVaultFactoryBase
    function tokenCreationPolicies() public view override returns (FactoryPolicy[] memory policies) {
        policies = new FactoryPolicy[](3);
        policies[0] = FactoryPolicy({
            target: "quoteToken",
            operator: "eq",
            value: abi.encode(quoteToken),
            description: "USD stablecoin quote only."
        });
        policies[1] = FactoryPolicy({
            target: "distribution.target",
            operator: "eq",
            value: abi.encode(uint8(DistributionTarget.VAULT)),
            description: "The non-pool supply (75%) is routed to this launch's vault."
        });
        policies[2] = FactoryPolicy({
            target: "poolTokenBps",
            operator: "eq",
            value: abi.encode(uint256(E.POOL_BPS)),
            description: "Exactly 25% of the supply seeds the pool."
        });
    }

    /// @notice Predicted vault address for `token`.
    function predictVault(address token) external view returns (address) {
        return
            LibClone.predictDeterministicAddressERC1967BeaconProxy(
                beacon, bytes32(uint256(uint160(token))), address(this)
            );
    }

    function upgradeVaultImplementation(address newImplementation) external override onlyGuardian {
        UpgradeableBeacon(beacon).upgradeTo(newImplementation);
        emit FlapVaultImplementationUpgraded(newImplementation);
    }

    function beaconImplementation() external view returns (address) {
        return UpgradeableBeacon(beacon).implementation();
    }
}
