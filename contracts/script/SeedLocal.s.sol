// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Script, console2} from "forge-std/Script.sol";
import {IPortal} from "src/flap/IPortal.sol";
import {IMintableERC20} from "src/interfaces/IExternal.sol";
import {XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";
import {CharacterLauncher, CharacterConfig} from "src/CharacterLauncher.sol";
import {MissionVault} from "src/MissionVault.sol";
import {TokenAddressLib} from "src/TokenAddressLib.sol";

/// @notice Optional demo data for the LOCAL dev chain (MockXVerifier deployment): anvil account 0 creates a character,
///         accounts 1 and 2 fill the raise (launch; 10% of it seeds the studio budget), account 0 funds and opens a
///         mission, account 1 joins it.
///         forge script script/SeedLocal.s.sol --rpc-url http://127.0.0.1:8545 --broadcast --slow
contract SeedLocal is Script {
    address internal constant PORTAL = 0x000042108465206185A077Edc3F3fd2b49060000;
    address internal constant USD = 0x190C989D5665a0e404B444b53CAE9AbCfb600157;
    uint256 internal constant PK0 = 0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80;
    uint256 internal constant PK1 = 0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d;
    uint256 internal constant PK2 = 0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a;

    function run() external {
        string memory json = vm.readFile(string.concat(vm.projectRoot(), "/deployments/local.json"));
        require(vm.parseJsonBool(json, ".mockXVerifier"), "local deployment must use the mock verifier");
        address factory = vm.parseJsonAddress(json, ".characterLauncherFactory");
        IMintableERC20 usd = IMintableERC20(USD);

        CharacterConfig memory c;
        c.name = "Demo Bunny";
        c.symbol = "DBUNNY";
        c.meta = "bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq";
        c.manifestHash = keccak256("demo-manifest");
        c.manifestURI = "ipfs://demo/manifest.json";
        c.targetRaise = 6_000 ether;
        c.deadline = uint64(block.timestamp + 7 days);
        c.salt = _mineSalt(keccak256(abi.encode(block.timestamp, block.prevrandao)));

        vm.startBroadcast(PK0);
        uint256 fee = IPortal(PORTAL).SALT_LOCK_FEE();
        CharacterLauncher l = CharacterLauncher(IPortal(PORTAL).newLauncher{value: fee}(factory, abi.encode(c)));
        usd.mint(vm.addr(PK0), 10_000 ether);
        vm.stopBroadcast();

        vm.startBroadcast(PK1);
        usd.mint(vm.addr(PK1), 10_000 ether);
        usd.approve(address(l), 2_400 ether);
        l.contribute(2_400 ether);
        vm.stopBroadcast();

        vm.startBroadcast(PK2);
        usd.mint(vm.addr(PK2), 10_000 ether);
        usd.approve(address(l), 3_600 ether);
        l.contribute(3_600 ether);
        vm.stopBroadcast();

        MissionVault v = MissionVault(payable(l.vault()));
        vm.startBroadcast(PK0);
        usd.approve(address(v), 500 ether);
        v.fund(500 ether);
        uint256 m = v.createMission(300 ether, 5_000_000 ether, uint64(block.timestamp + 1 days), "ipfs://demo-mission");
        vm.stopBroadcast();

        address a1 = vm.addr(PK1);
        XGeneralProof memory p = XGeneralProof({
            tweetId: uint128(block.timestamp), xHandle: "demo_user", xId: 1, substring: v.joinCode(m, a1)
        });
        vm.startBroadcast(PK1);
        v.join(m, p, "");
        vm.stopBroadcast();

        console2.log("launcher", address(l));
        console2.log("token   ", l.token());
        console2.log("vault   ", address(v));
        console2.log("mission ", m);
        console2.log("studio budget (10% of the raise)", v.studioBudget());
    }

    function _mineSalt(bytes32 seed) internal pure returns (bytes32 salt) {
        bytes32 codeHash = TokenAddressLib.initCodeHash(TokenAddressLib.TOKEN_IMPL);
        address portal_ = PORTAL;
        for (uint256 i;; ++i) {
            uint256 h;
            assembly ("memory-safe") {
                mstore(0x00, seed)
                mstore(0x20, i)
                salt := keccak256(0x00, 0x40)
                let ptr := mload(0x40)
                mstore8(ptr, 0xff)
                mstore(add(ptr, 1), shl(96, portal_))
                mstore(add(ptr, 21), salt)
                mstore(add(ptr, 53), codeHash)
                h := keccak256(ptr, 85)
            }
            if (uint16(h) == 0x7777) return salt;
        }
    }
}
