// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test, Vm, console2} from "forge-std/Test.sol";
import {LibClone} from "solady/utils/LibClone.sol";

import {IPortal} from "src/flap/IPortal.sol";
import {LaunchVaultAddresses} from "src/flap/LaunchVaultAddresses.sol";
import {IXGeneralVerifier, XGeneralProof} from "src/interfaces/IXGeneralVerifier.sol";
import {IMintableERC20, IUniswapV2Router02, IUniswapV2Pair} from "src/interfaces/IExternal.sol";
import {IFlapTaxToken, IFlapTaxProcessor} from "src/interfaces/IFlapPortalUI.sol";
import {CharacterLauncher, CharacterConfig} from "src/CharacterLauncher.sol";
import {CharacterLauncherFactory} from "src/CharacterLauncherFactory.sol";
import {MissionVault} from "src/MissionVault.sol";
import {MissionVaultFactory} from "src/MissionVaultFactory.sol";
import {TokenAddressLib} from "src/TokenAddressLib.sol";

/// @notice Test-only verifier: a proof is "signed" when `signature == abi.encode(keccak256(abi.encode(proof)))`, so
///         tampering with any proof field makes it fail, like the real EIP-712 oracle signature.
contract SigMockXVerifier is IXGeneralVerifier {
    function verify(XGeneralProof calldata proof, bytes calldata signature) external pure returns (bool) {
        return keccak256(signature) == keccak256(abi.encode(keccak256(abi.encode(proof))));
    }

    function sign(XGeneralProof memory proof) external pure returns (bytes memory) {
        return abi.encode(keccak256(abi.encode(proof)));
    }
}

/// @notice Shared fork setup: the live BSC-testnet Portal, USD quote, PancakeSwap V2. No admin pranks anywhere:
///         the testnet Portal does not enforce factory enablement, so our unapproved factories work as-is.
abstract contract CharacterForkBase is Test {
    address internal constant PORTAL = 0x000042108465206185A077Edc3F3fd2b49060000;
    address internal constant GUARDIAN = 0x00004d58290854c5E9880F4b5B1993c6Ad8b0000;
    address internal constant TOKEN_IMPL = 0x7777c57ff7dc441c1715b2e36fa581c48B782222;
    address internal constant USD = 0x190C989D5665a0e404B444b53CAE9AbCfb600157;
    address internal constant X_VERIFIER = 0x236C4AF8e0674fB22a139DDE4C2A518CBA819932;
    address internal constant PANCAKE_V2_ROUTER = 0xD99D1c33F9fC3444f8101754aBC46c52416550D1;
    address internal constant ALT_V2_ROUTER = 0xc9D63ddCB9549578057EAB6A83a543DdFEE2b8c3;
    address internal constant PANCAKE_V2_FACTORY = 0x6725F303b657a9451d8BA641348b6761A6CC7a17;

    IPortal internal portal = IPortal(PORTAL);
    IMintableERC20 internal usd = IMintableERC20(USD);

    SigMockXVerifier internal mockVerifier;
    MissionVaultFactory internal vaultFactory;
    CharacterLauncherFactory internal launcherFactory;

    // Plain accounts with no code on BSC testnet.
    address internal creator = address(uint160(0xC0DE1001));
    address internal alice = address(uint160(0xC0DE1002));
    address internal bob = address(uint160(0xC0DE1003));
    address internal carol = address(uint160(0xC0DE1004));
    address internal trader = address(uint160(0xC0DE1005));
    address internal attester = address(uint160(0xC0DE1006));
    address internal stranger = address(uint160(0xC0DE1007));
    address internal treasury = address(uint160(0xC0DE1008));

    uint256 internal protocolRaiseBps = 500;
    uint256 internal protocolRevenueBps = 2000;

    uint256 internal saltCounter;

    function setUp() public virtual {
        string memory rpc = vm.envOr("BSC_TESTNET_RPC_URL", string("https://bsc-testnet-rpc.publicnode.com"));
        uint256 forkBlock = vm.envOr("FORK_BLOCK", uint256(0));
        if (forkBlock == 0) vm.createSelectFork(rpc);
        else vm.createSelectFork(rpc, forkBlock);
        require(block.chainid == 97, "expects BSC testnet");
        assertEq(LaunchVaultAddresses.hub(), PORTAL);

        address[8] memory accts = [creator, alice, bob, carol, trader, attester, stranger, treasury];
        for (uint256 i; i < accts.length; ++i) {
            require(accts[i].code.length == 0, "test account has code");
            vm.deal(accts[i], 10 ether);
        }

        mockVerifier = new SigMockXVerifier();
        _deployFactories(address(mockVerifier));

        _mintUsd(alice, 100_000 ether);
        _mintUsd(bob, 100_000 ether);
        _mintUsd(carol, 100_000 ether);
        _mintUsd(creator, 100_000 ether);
        _mintUsd(trader, 10_000_000 ether);
    }

    function _deployFactories(address verifier_) internal {
        // The vault factory pins the launcher factory, which pins the vault factory: predict the next address.
        address predicted = vm.computeCreateAddress(address(this), vm.getNonce(address(this)) + 1);
        vaultFactory = new MissionVaultFactory(predicted, USD, attester, verifier_, treasury, protocolRevenueBps);
        launcherFactory =
            new CharacterLauncherFactory(PORTAL, GUARDIAN, address(vaultFactory), USD, treasury, protocolRaiseBps);
        assertEq(address(launcherFactory), predicted, "launcher factory address prediction");
    }

    // ─────────────────────────── helpers ───────────────────────────

    function _mintUsd(address to, uint256 amount) internal {
        vm.startPrank(to);
        usd.mint(to, amount); // the testnet USD has an open mint
        vm.stopPrank();
    }

    /// @dev A salt whose predicted token (TokenAddressLib formula) ends in 0x7777. Hashes in place without growing
    ///      memory, so mining stays cheap.
    function _mineSalt(bytes32 seed) internal returns (bytes32 salt) {
        uint256 start = ++saltCounter << 128;
        bytes32 codeHash = TokenAddressLib.initCodeHash(TOKEN_IMPL);
        address portal_ = PORTAL;
        for (uint256 i = start;; ++i) {
            uint256 h;
            assembly ("memory-safe") {
                mstore(0x00, seed)
                mstore(0x20, i)
                salt := keccak256(0x00, 0x40)
                let p := mload(0x40)
                mstore8(p, 0xff)
                mstore(add(p, 1), shl(96, portal_))
                mstore(add(p, 21), salt)
                mstore(add(p, 53), codeHash)
                h := keccak256(p, 85)
            }
            if (uint16(h) == 0x7777) {
                assertEq(TokenAddressLib.predictToken(salt), address(uint160(h)));
                return salt;
            }
        }
    }

    function _config(bytes32 seed, uint256 target) internal returns (CharacterConfig memory c) {
        c.name = "Bunny Hero";
        c.symbol = "BUNNY";
        c.meta = "bafkreig4y5nwb4izyilbbmiydumvkld446d4k7j4ohg3x3q2lfel3fo4yq";
        c.manifestHash = keccak256("manifest-v1");
        c.manifestURI = "ipfs://bafybeimanifestexample/manifest.json";
        c.targetRaise = target;
        c.deadline = uint64(block.timestamp + 7 days);
        c.salt = _mineSalt(seed);
    }

    function _newLauncher(CharacterConfig memory c) internal returns (CharacterLauncher l) {
        uint256 fee = portal.SALT_LOCK_FEE();
        vm.startPrank(creator);
        l = CharacterLauncher(portal.newLauncher{value: fee}(address(launcherFactory), abi.encode(c)));
        vm.stopPrank();
    }

    function _contribute(CharacterLauncher l, address who, uint256 amount) internal returns (uint256 accepted) {
        vm.startPrank(who);
        usd.approve(address(l), amount);
        accepted = l.contribute(amount);
        vm.stopPrank();
    }

    /// @dev Create a launcher and fill it (alice 40%, bob 60%) so it launches.
    function _launched(bytes32 seed, uint256 target) internal returns (CharacterLauncher l, MissionVault v) {
        l = _newLauncher(_config(seed, target));
        _contribute(l, alice, target * 4 / 10);
        _contribute(l, bob, target);
        assertTrue(l.launched(), "launched");
        v = MissionVault(payable(l.vault()));
    }

    function _swap(address router, address from, address to, uint256 amountIn) internal {
        address[] memory path = new address[](2);
        path[0] = from;
        path[1] = to;
        IMintableERC20(from).approve(router, amountIn);
        IUniswapV2Router02(router)
            .swapExactTokensForTokensSupportingFeeOnTransferTokens(amountIn, 0, path, trader, block.timestamp + 600);
    }

    function _taxLiquidated(address proc) internal view returns (bool) {
        IFlapTaxProcessor t = IFlapTaxProcessor(proc);
        return t.feeQuoteBalance() > 0 || t.marketQuoteBalance() > 0 || t.lpQuoteBalance() > 0;
    }

    /// @dev Trade on the real pool until tax has been liquidated into quote in the TaxProcessor.
    function _trade(address token, address router) internal {
        vm.warp(block.timestamp + 601); // past the anti-sniper window
        address proc = IFlapTaxToken(token).taxProcessor();
        vm.startPrank(trader);
        _swap(router, USD, token, 2_000 ether);
        for (uint256 i; i < 80; ++i) {
            if (_taxLiquidated(proc)) break;
            uint256 sellAmt = IMintableERC20(token).balanceOf(trader) * 30 / 100;
            if (sellAmt == 0) break;
            _swap(router, token, USD, sellAmt);
            _swap(router, USD, token, 500 ether);
        }
        vm.stopPrank();
    }

    /// @dev USD balance == mission free + mission reserved (incl. unclaimed awards) + studio + creator claimable.
    ///      The views fold pending (unrecognized) revenue into the three buckets, so this holds before and after sync.
    function _assertUsdInvariant(MissionVault v) internal view {
        (uint256 freeQ, uint256 reservedQ,,) = v.budgets();
        assertEq(
            usd.balanceOf(address(v)),
            freeQ + reservedQ + v.studioBudget() + v.creatorClaimable() + v.protocolClaimable(),
            "USD invariant"
        );
        assertLe(v.accountedQuote(), usd.balanceOf(address(v)), "baseline <= balance");
    }

    function _proof(uint128 tweetId, string memory handle, uint128 xId, string memory substring)
        internal
        pure
        returns (XGeneralProof memory p)
    {
        p = XGeneralProof({tweetId: tweetId, xHandle: handle, xId: xId, substring: substring});
    }

    function _join(MissionVault v, uint256 missionId, address who, uint128 tweetId, string memory handle, uint128 xId)
        internal
    {
        XGeneralProof memory p = _proof(tweetId, handle, xId, v.joinCode(missionId, who));
        bytes memory sig = mockVerifier.sign(p);
        vm.startPrank(who);
        v.join(missionId, p, sig);
        vm.stopPrank();
    }
}
