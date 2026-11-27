// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {CharacterLauncherFactory} from "src/CharacterLauncherFactory.sol";
import {MissionVaultFactory} from "src/MissionVaultFactory.sol";
import {MockXVerifier} from "src/mocks/MockXVerifier.sol";
import {PlatformXVerifier} from "src/PlatformXVerifier.sol";

/// @notice Deploys MissionVaultFactory + CharacterLauncherFactory (paired) and writes
///         `deployments/<DEPLOYMENT_NAME>.json`.
///
///   Env:
///     DEPLOYER_PRIVATE_KEY   required
///     DEPLOYMENT_NAME        "local" (default) or "testnet"
///     ATTESTER               mission settlement signer (default: deployer)
///     USE_MOCK_X_VERIFIER    "true" deploys MockXVerifier (ACCEPTS ANY PROOF, local dev only); refused for "testnet"
///     X_VERIFIER             use an existing verifier instead (e.g. Flap's 0x236C...9932); kind "external"
///     X_SIGNER               PlatformXVerifier signer (default: ATTESTER)
///     X_VERIFIER_OWNER       PlatformXVerifier owner, may rotate the signer (default: deployer)
///   Default verifier (no mock, no X_VERIFIER): a fresh PlatformXVerifier; kind "platform".
///     PROTOCOL_TREASURY      receives the protocol shares (default: deployer)
///     PROTOCOL_RAISE_BPS     protocol share of each raise (default 500; 0 = none, it stays in the pool; max 500)
///     PROTOCOL_REVENUE_BPS   protocol share of vault tax revenue (default 2000; 0 = none, it goes to missions; max 2000)
///     QUOTE_TOKEN            override the quote token (default: testnet USD)
contract Deploy is Script {
    address internal constant PORTAL = 0x000042108465206185A077Edc3F3fd2b49060000;
    address internal constant GUARDIAN = 0x00004d58290854c5E9880F4b5B1993c6Ad8b0000;
    address internal constant USD = 0x190C989D5665a0e404B444b53CAE9AbCfb600157;

    // Run state (storage keeps the stack shallow).
    address internal deployer;
    string internal name;
    address internal attester;
    address internal quote;
    address internal xSigner;
    address internal xOwner;
    address internal treasury;
    uint256 internal raiseBps;
    uint256 internal revenueBps;
    address internal verifier;
    string internal kind;
    CharacterLauncherFactory internal lf;
    MissionVaultFactory internal vf;

    function run() external {
        uint256 pk = vm.envUint("DEPLOYER_PRIVATE_KEY");
        deployer = vm.addr(pk);
        name = vm.envOr("DEPLOYMENT_NAME", string("local"));
        bool isTestnet = keccak256(bytes(name)) == keccak256("testnet");
        require(isTestnet || keccak256(bytes(name)) == keccak256("local"), "DEPLOYMENT_NAME must be local or testnet");
        require(block.chainid == 97, "expects chain id 97 (BSC testnet or an anvil fork of it)");

        attester = vm.envOr("ATTESTER", deployer);
        quote = vm.envOr("QUOTE_TOKEN", USD);
        bool useMock = vm.envOr("USE_MOCK_X_VERIFIER", false);
        require(!(useMock && isTestnet), "refusing to deploy MockXVerifier (accepts any proof) to testnet");
        address externalVerifier = vm.envOr("X_VERIFIER", address(0));
        require(!(useMock && externalVerifier != address(0)), "set either USE_MOCK_X_VERIFIER or X_VERIFIER");
        xSigner = vm.envOr("X_SIGNER", attester);
        xOwner = vm.envOr("X_VERIFIER_OWNER", deployer);
        treasury = vm.envOr("PROTOCOL_TREASURY", deployer);
        raiseBps = vm.envOr("PROTOCOL_RAISE_BPS", uint256(500));
        revenueBps = vm.envOr("PROTOCOL_REVENUE_BPS", uint256(2000));

        vm.startBroadcast(pk);
        if (useMock) {
            verifier = address(new MockXVerifier());
            kind = "mock";
        } else if (externalVerifier != address(0)) {
            verifier = externalVerifier;
            kind = "external";
        } else {
            verifier = address(new PlatformXVerifier(xSigner, xOwner));
            kind = "platform";
        }

        // The two factories pin each other: predict the launcher factory's address (deployed right after).
        address predicted = vm.computeCreateAddress(deployer, vm.getNonce(deployer) + 1);
        vf = new MissionVaultFactory(predicted, quote, attester, verifier, treasury, revenueBps);
        lf = new CharacterLauncherFactory(PORTAL, GUARDIAN, address(vf), quote, treasury, raiseBps);
        require(address(lf) == predicted, "launcher factory address prediction failed");
        vm.stopBroadcast();

        _writeJson(useMock);
    }

    function _writeJson(bool useMock) internal {
        string memory k = "deployment";
        vm.serializeString(k, "name", name);
        vm.serializeUint(k, "chainId", block.chainid);
        vm.serializeUint(k, "blockNumber", block.number);
        vm.serializeAddress(k, "deployer", deployer);
        vm.serializeAddress(k, "characterLauncherFactory", address(lf));
        vm.serializeAddress(k, "missionVaultFactory", address(vf));
        vm.serializeAddress(k, "xVerifier", verifier);
        vm.serializeBool(k, "mockXVerifier", useMock);
        vm.serializeString(k, "xVerifierKind", kind);
        if (keccak256(bytes(kind)) == keccak256("platform")) {
            vm.serializeAddress(k, "xVerifierSigner", xSigner);
            vm.serializeAddress(k, "xVerifierOwner", xOwner);
        }
        vm.serializeAddress(k, "attester", attester);
        vm.serializeAddress(k, "protocolTreasury", treasury);
        vm.serializeUint(k, "protocolRaiseBps", raiseBps);
        vm.serializeUint(k, "protocolRevenueBps", revenueBps);
        vm.serializeAddress(k, "quoteToken", quote);
        vm.serializeAddress(k, "launcherBeacon", lf.beacon());
        string memory json = vm.serializeAddress(k, "vaultBeacon", vf.beacon());
        string memory path = string.concat(vm.projectRoot(), "/deployments/", name, ".json");
        vm.writeJson(json, path);

        console2.log("CharacterLauncherFactory", address(lf));
        console2.log("MissionVaultFactory     ", address(vf));
        console2.log("X verifier              ", verifier, kind);
        console2.log("written", path);
    }
}
