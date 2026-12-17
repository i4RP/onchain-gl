// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IERC1271} from "@openzeppelin/contracts/interfaces/IERC1271.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Ownable} from "@openzeppelin/contracts/access/Ownable.sol";
import {Base} from "./Base.t.sol";
import {PayoutVault} from "../src/PayoutVault.sol";
import {ISwapAdapter} from "../src/ISwapAdapter.sol";
import {MockSwapAdapter} from "./mocks/MockSwapAdapter.sol";

contract Wallet1271 is IERC1271 {
    address public immutable owner;

    constructor(address owner_) {
        owner = owner_;
    }

    function isValidSignature(bytes32 hash, bytes memory sig) external view returns (bytes4) {
        return ECDSA.recover(hash, sig) == owner ? IERC1271.isValidSignature.selector : bytes4(0);
    }
}

contract PayoutVaultTest is Base {
    uint256 internal constant WIN_100X_10BPS = 9_803921; // 100 * 0.1 / 1.02

    // ───────────── deposits / withdrawals ─────────────

    function test_depositAndInstantWithdraw() public {
        _fund(alice, 100 * U);
        assertEq(vault.claimableBalance(alice), 100 * U);
        vm.prank(alice);
        vault.withdraw(40 * U);
        assertEq(usdc.balanceOf(alice), 40 * U);
        assertEq(vault.claimableBalance(alice), 60 * U);
        vm.prank(alice);
        vm.expectRevert(PayoutVault.InsufficientBalance.selector);
        vault.withdraw(61 * U);
        _assertSolvent();
    }

    function test_withdrawDelayFlow() public {
        vault.setWithdrawDelay(60);
        _fund(alice, 100 * U);
        vm.startPrank(alice);
        vm.expectRevert(PayoutVault.WithdrawDelayActive.selector);
        vault.withdraw(1);

        vault.requestWithdraw(70 * U);
        assertEq(vault.claimableBalance(alice), 30 * U);
        (uint128 amt, uint64 readyAt) = vault.pendingWithdrawal(alice);
        assertEq(amt, 70 * U);
        assertEq(readyAt, block.timestamp + 60);

        vm.expectRevert(PayoutVault.NotReady.selector);
        vault.completeWithdraw();

        vault.cancelWithdraw();
        assertEq(vault.claimableBalance(alice), 100 * U);
        vault.requestWithdraw(100 * U);
        vm.warp(block.timestamp + 60);
        vault.completeWithdraw();
        vm.stopPrank();
        assertEq(usdc.balanceOf(alice), 100 * U);
        assertEq(vault.totalUserFunds(), 0);
        _assertSolvent();
    }

    /// A user cannot dodge a loss by requesting a withdrawal after signing the order.
    function test_withdrawRequestCannotFrontrunSettlement() public {
        vault.setWithdrawDelay(60);
        _fund(alice, 100 * U);
        PayoutVault.Order memory o = _order(alice, true, 100, 100 * U, false);
        vm.prank(alice);
        vault.requestWithdraw(100 * U);

        _settle(ALICE_PK, o, P0, _down(60)); // raw -60%
        (uint128 amt,) = vault.pendingWithdrawal(alice);
        assertEq(amt, 40 * U);
        assertEq(vault.poolBalance(), 60 * U);

        vm.warp(block.timestamp + 60);
        vm.prank(alice);
        vault.completeWithdraw();
        assertEq(usdc.balanceOf(alice), 40 * U);
        _assertSolvent();
    }

    // ───────────── FIFO queue from a zero pool ─────────────

    function test_zeroPool_winnersQueue_losersPayInOrder() public {
        _fund(alice, 100 * U);
        _fund(bob, 100 * U);
        _fund(carol, 100 * U);
        assertEq(vault.poolBalance(), 0);

        // alice wins against an empty pool -> margin stays hers, profit is queued
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        assertEq(vault.claimableBalance(alice), 100 * U);
        assertEq(vault.queuedOf(alice), WIN_100X_10BPS);
        // bob wins -> behind alice
        _play(BOB_PK, true, 100, 100 * U, _up(10));
        assertEq(vault.queueLength(), 2);
        assertEq(vault.totalQueued(), 2 * WIN_100X_10BPS);

        // carol loses 5 USDC -> partial payment to the head (alice) only
        _play(CAROL_PK, false, 50, 100 * U, _up(10));
        assertEq(vault.claimableBalance(carol), 95 * U);
        assertEq(vault.claimableBalance(alice), 105 * U);
        assertEq(vault.queuedOf(alice), WIN_100X_10BPS - 5 * U);
        assertEq(vault.queuedOf(bob), WIN_100X_10BPS);
        assertEq(vault.poolBalance(), 0);
        assertEq(vault.queueHead(), 0);
        (address headUser, uint256 headAmt) = vault.queueEntry(0);
        assertEq(headUser, alice);
        assertEq(headAmt, WIN_100X_10BPS - 5 * U);

        // carol is liquidated for 95 -> alice then bob are paid in full, remainder stays in the pool
        _play(CAROL_PK, false, 100, 95 * U, _up(100));
        assertEq(vault.claimableBalance(carol), 0);
        assertEq(vault.claimableBalance(alice), 100 * U + WIN_100X_10BPS);
        assertEq(vault.claimableBalance(bob), 100 * U + WIN_100X_10BPS);
        assertEq(vault.totalQueued(), 0);
        assertEq(vault.queueHead(), 2);
        assertEq(vault.poolBalance(), 100 * U - 2 * WIN_100X_10BPS);
        _assertSolvent();

        // with a funded pool and an empty queue, a win is paid instantly
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        assertEq(vault.claimableBalance(alice), 100 * U + 2 * WIN_100X_10BPS);
        assertEq(vault.totalQueued(), 0);
        _assertSolvent();
    }

    function test_partialImmediatePayment_restQueued() public {
        _fund(alice, 100 * U);
        _fund(carol, 100 * U);
        _play(CAROL_PK, false, 10, 40 * U, _up(100)); // loses 4
        assertEq(vault.poolBalance(), 4 * U);

        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        assertEq(vault.claimableBalance(alice), 104 * U);
        assertEq(vault.queuedOf(alice), WIN_100X_10BPS - 4 * U);
        assertEq(vault.poolBalance(), 0);
        _assertSolvent();
    }

    function test_newWinnerNeverJumpsTheQueue() public {
        _fund(alice, 100 * U);
        _fund(bob, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, _up(10)); // queued
        // bob wins while alice is still queued: everything goes behind her
        _play(BOB_PK, true, 100, 100 * U, _up(10));
        assertEq(vault.claimableBalance(bob), 100 * U);
        usdc.mint(address(this), 12 * U);
        usdc.approve(address(vault), 12 * U);
        vault.fundPool(12 * U);
        assertEq(vault.queuedOf(alice), 0);
        assertEq(vault.queuedOf(bob), 2 * WIN_100X_10BPS - 12 * U);
        _assertSolvent();
    }

    function test_processQueue_publicAndBounded() public {
        _fund(alice, 250 * U);
        for (uint256 i; i < 12; i++) {
            _play(ALICE_PK, true, 100, 10 * U, _up(10));
        }
        assertEq(vault.queueLength(), 12);
        // seed without auto-processing by donating directly, then crank manually
        usdc.mint(address(this), 100 * U);
        usdc.approve(address(vault), 100 * U);
        vault.fundPool(100 * U); // processes 8
        assertEq(vault.queueHead(), 8);
        vm.prank(bob);
        uint256 paid = vault.processQueue(2);
        assertEq(vault.queueHead(), 10);
        assertEq(paid, 2 * 980392);
        vault.processQueue(100);
        assertEq(vault.queueHead(), 12);
        assertEq(vault.totalQueued(), 0);
        _assertSolvent();
    }

    // ───────────── liquidation / margin return ─────────────

    function test_liquidation_losesExactlyTheMargin() public {
        _fund(alice, 150 * U);
        _play(ALICE_PK, true, 100, 100 * U, _down(500)); // raw -500%
        assertEq(vault.claimableBalance(alice), 50 * U);
        assertEq(vault.poolBalance(), 100 * U);
        assertEq(token.balanceOf(alice), 10e18); // $10 lost => 1 token
        _assertSolvent();
    }

    function test_partialLoss_restOfMarginImmediatelyUsable() public {
        _fund(alice, 100 * U);
        _play(ALICE_PK, true, 10, 100 * U, _down(100)); // raw -10%
        assertEq(vault.claimableBalance(alice), 90 * U);
        assertEq(token.balanceOf(alice), 1e18);
        vm.prank(alice);
        vault.withdraw(90 * U);
        assertEq(usdc.balanceOf(alice), 90 * U);
        _assertSolvent();
    }

    function test_flatPrice_noop() public {
        _fund(alice, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, P0);
        assertEq(vault.claimableBalance(alice), 100 * U);
        assertEq(vault.poolBalance(), 0);
        assertEq(vault.positionsSettled(), 1);
    }

    // ───────────── signatures ─────────────

    function _signed(uint64 exit_)
        internal
        returns (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s, bytes memory es)
    {
        o = _order(alice, true, 100, 100 * U, false);
        s = _settlement(o, P0, exit_);
        us = _sign(ALICE_PK, s.orderHash);
        es = _sign(SIGNER_PK, vault.hashSettlement(s));
    }

    function test_rejects_wrongUserSigner() public {
        _fund(alice, 100 * U);
        (PayoutVault.Order memory o,, PayoutVault.Settlement memory s, bytes memory es) = _signed(_down(10));
        bytes memory forged = _sign(BOB_PK, s.orderHash);
        vm.expectRevert(PayoutVault.BadUserSignature.selector);
        vault.settlePosition(o, forged, s, es);
    }

    function test_rejects_tamperedOrder() public {
        _fund(alice, 100 * U);
        (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s, bytes memory es) =
            _signed(_up(10));
        o.isLong = false;
        vm.expectRevert(PayoutVault.OrderHashMismatch.selector);
        vault.settlePosition(o, us, s, es);

        // even if the engine signs a settlement for the tampered order, the user's signature no longer matches
        s = _settlement(o, P0, _up(10));
        es = _sign(SIGNER_PK, vault.hashSettlement(s));
        vm.expectRevert(PayoutVault.BadUserSignature.selector);
        vault.settlePosition(o, us, s, es);
    }

    function test_rejects_wrongEngineSigner() public {
        _fund(alice, 100 * U);
        (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s,) = _signed(_up(10));
        bytes memory forged = _sign(ALICE_PK, vault.hashSettlement(s));
        vm.expectRevert(PayoutVault.BadEngineSignature.selector);
        vault.settlePosition(o, us, s, forged);
    }

    function test_rejects_tamperedPrice() public {
        _fund(alice, 100 * U);
        (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s, bytes memory es) =
            _signed(_down(10));
        s.exitPrice = _up(100);
        vm.expectRevert(PayoutVault.BadEngineSignature.selector);
        vault.settlePosition(o, us, s, es);
    }

    function test_rejects_malformedSignature() public {
        _fund(alice, 100 * U);
        (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s,) = _signed(_up(10));
        vm.expectRevert(PayoutVault.BadEngineSignature.selector);
        vault.settlePosition(o, us, s, hex"1234");
    }

    function test_rejects_replay() public {
        _fund(alice, 200 * U);
        (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s, bytes memory es) =
            _signed(_down(10));
        vault.settlePosition(o, us, s, es);
        assertTrue(vault.usedOrder(s.orderHash));
        vm.expectRevert(PayoutVault.OrderUsed.selector);
        vault.settlePosition(o, us, s, es);
    }

    function test_rejects_expiredOrder() public {
        _fund(alice, 100 * U);
        (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s, bytes memory es) =
            _signed(_down(10));
        vm.warp(block.timestamp + 61);
        vm.expectRevert(PayoutVault.OrderExpired.selector);
        vault.settlePosition(o, us, s, es);
    }

    function test_rejects_non250msSettlement() public {
        _fund(alice, 100 * U);
        PayoutVault.Order memory o = _order(alice, true, 100, 100 * U, false);
        PayoutVault.Settlement memory s = _settlement(o, P0, _up(10));
        s.settleTime = s.orderTime + 251;
        bytes memory us = _sign(ALICE_PK, s.orderHash);
        bytes memory es = _sign(SIGNER_PK, vault.hashSettlement(s));
        vm.expectRevert(PayoutVault.BadSettleTime.selector);
        vault.settlePosition(o, us, s, es);
    }

    function test_rejects_staleAndFutureSettlement() public {
        _fund(alice, 100 * U);
        PayoutVault.Order memory o = _order(alice, true, 100, 100 * U, false);
        o.deadline = uint64(block.timestamp + 1 hours);
        PayoutVault.Settlement memory s = _settlement(o, P0, _up(10));
        bytes memory us = _sign(ALICE_PK, s.orderHash);
        bytes memory es = _sign(SIGNER_PK, vault.hashSettlement(s));
        vm.warp(block.timestamp + 121);
        vm.expectRevert(PayoutVault.SettlementStale.selector);
        vault.settlePosition(o, us, s, es);

        s.orderTime = uint64((block.timestamp + 31) * 1000 - 250);
        s.settleTime = s.orderTime + 250;
        es = _sign(SIGNER_PK, vault.hashSettlement(s));
        vm.expectRevert(PayoutVault.SettlementFromFuture.selector);
        vault.settlePosition(o, us, s, es);
    }

    function test_rejects_badLeverageAndMargin() public {
        _fund(alice, 1_000 * U);
        PayoutVault.Order memory o = _order(alice, true, 3, 10 * U, false);
        vm.expectRevert(PayoutVault.BadLeverage.selector);
        this.settleExt(ALICE_PK, o, P0, _up(10));

        vault.setRiskParams(50, 250 * U, 250 * U, 500, 0.2e18, 5, 0.1e18, 0);
        o = _order(alice, true, 100, 10 * U, false);
        vm.expectRevert(PayoutVault.BadLeverage.selector);
        this.settleExt(ALICE_PK, o, P0, _up(10));

        o = _order(alice, true, 10, 0, false);
        vm.expectRevert(PayoutVault.ZeroMargin.selector);
        this.settleExt(ALICE_PK, o, P0, _up(10));

        o = _order(bob, true, 10, 10 * U, false);
        vm.expectRevert(PayoutVault.InsufficientBalance.selector);
        this.settleExt(BOB_PK, o, P0, _up(10));
    }

    /// @dev external wrapper so vm.expectRevert targets the settlePosition call depth correctly
    function settleExt(uint256 pk, PayoutVault.Order memory o, uint64 entry, uint64 exit_) external {
        PayoutVault.Settlement memory s = _settlement(o, entry, exit_);
        bytes memory us = _sign(pk, s.orderHash);
        bytes memory es = _sign(SIGNER_PK, vault.hashSettlement(s));
        vault.settlePosition(o, us, s, es);
    }

    function test_anyoneCanRelay() public {
        _fund(alice, 100 * U);
        (PayoutVault.Order memory o, bytes memory us, PayoutVault.Settlement memory s, bytes memory es) =
            _signed(_down(10));
        vm.prank(carol);
        vault.settlePosition(o, us, s, es);
        assertEq(vault.claimableBalance(alice), 90 * U);
    }

    /// Digest must equal `hashOrder` / `hashSettlement` from shared/src/eip712.ts (viem).
    function test_hashesMatchTypeScript() public {
        vm.chainId(31337);
        address fixedVault = 0x00000000000000000000000000000000000BeC50;
        deployCodeTo(
            "PayoutVault.sol:PayoutVault",
            abi.encode(IERC20(address(usdc)), token, address(this), signer, uint64(0)),
            fixedVault
        );
        PayoutVault v = PayoutVault(fixedVault);
        PayoutVault.Order memory o = PayoutVault.Order({
            user: 0x1111111111111111111111111111111111111111,
            isLong: true,
            leverage: 100,
            margin: 25_000000,
            useQueue: false,
            nonce: 42,
            deadline: 1_800_000_000
        });
        bytes32 oh = v.hashOrder(o);
        assertEq(oh, 0x063c74351b2479f0f88f4cc90e2b1afd7fce09fed69af22700c445b7ddd2faaf);
        PayoutVault.Settlement memory s = PayoutVault.Settlement({
            orderHash: oh,
            entryPrice: 180_12345678,
            exitPrice: 180_22345678,
            orderTime: 1_799_999_000_000,
            settleTime: 1_799_999_000_250
        });
        assertEq(v.hashSettlement(s), 0x615edda48c77c7669cc2a807e6fae862c821127642127d95197702508313e0fe);
    }

    // ───────────── session keys / smart wallets ─────────────

    function test_sessionKey() public {
        _fund(alice, 100 * U);
        // bob's key acts as alice's browser session key
        PayoutVault.Order memory o = _order(alice, true, 10, 10 * U, false);
        vm.expectRevert(PayoutVault.BadUserSignature.selector);
        this.settleExt(BOB_PK, o, P0, _down(100));

        vm.prank(alice);
        vault.setSessionKey(bob, uint64(block.timestamp + 30));
        this.settleExt(BOB_PK, o, P0, _down(100));
        assertEq(vault.claimableBalance(alice), 99 * U);

        // a session key only ever signs for its own user
        _fund(carol, 100 * U);
        o = _order(carol, true, 10, 10 * U, false);
        vm.expectRevert(PayoutVault.BadUserSignature.selector);
        this.settleExt(BOB_PK, o, P0, _down(100));

        vm.warp(block.timestamp + 31);
        o = _order(alice, true, 10, 10 * U, false);
        vm.expectRevert(PayoutVault.BadUserSignature.selector);
        this.settleExt(BOB_PK, o, P0, _down(100));

        // revocation
        vm.prank(alice);
        vault.setSessionKey(bob, uint64(block.timestamp + 30));
        vm.prank(alice);
        vault.setSessionKey(bob, 0);
        vm.expectRevert(PayoutVault.BadUserSignature.selector);
        this.settleExt(BOB_PK, o, P0, _down(100));
    }

    function test_erc1271Wallet() public {
        Wallet1271 w = new Wallet1271(alice);
        _fund(address(w), 100 * U);
        PayoutVault.Order memory o = _order(address(w), true, 10, 10 * U, false);
        this.settleExt(ALICE_PK, o, P0, _down(100));
        assertEq(vault.claimableBalance(address(w)), 99 * U);

        o = _order(address(w), true, 10, 10 * U, false);
        vm.expectRevert(PayoutVault.BadUserSignature.selector);
        this.settleExt(BOB_PK, o, P0, _down(100));
    }

    // ───────────── queue balance as margin ─────────────

    function test_useQueue_lossCancelsIouWithoutMovingUsdc() public {
        _fund(alice, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        uint256 q = vault.queuedOf(alice);
        assertEq(q, WIN_100X_10BPS);

        _settle(ALICE_PK, _order(alice, false, 100, q, true), P0, _up(50)); // raw -50%
        uint256 loss = (q * 0.5e18) / 1e18;
        assertEq(vault.queuedOf(alice), q - loss);
        assertEq(vault.totalQueued(), q - loss);
        // the post-settle crank already netted the debt against her head entry
        assertEq(vault.queueDebt(alice), 0);
        (, uint256 headAmt) = vault.queueEntry(0);
        assertEq(headAmt, q - loss);
        assertEq(vault.poolBalance(), 0);
        assertEq(vault.claimableBalance(alice), 100 * U);
        assertEq(token.balanceOf(alice), (loss * 0.1e18) / 1e6);

        // funding the pool pays only the net amount
        usdc.mint(address(this), 1_000 * U);
        usdc.approve(address(vault), 1_000 * U);
        vault.fundPool(1_000 * U);
        assertEq(vault.queuedOf(alice), 0);
        assertEq(vault.queueDebt(alice), 0);
        assertEq(vault.claimableBalance(alice), 100 * U + q - loss);
        assertEq(vault.queueHead(), 1);
        assertEq(vault.poolBalance(), 1_000 * U - (q - loss));
        _assertSolvent();
    }

    function test_useQueue_fullLossClearsEntry() public {
        _fund(alice, 100 * U);
        _fund(bob, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        _play(BOB_PK, true, 100, 100 * U, _up(10));
        _settle(ALICE_PK, _order(alice, true, 100, WIN_100X_10BPS, true), P0, _down(200));
        assertEq(vault.queuedOf(alice), 0);
        // alice's dead entry was skipped by the post-settle crank
        assertEq(vault.queueHead(), 1);
        assertEq(vault.totalQueued(), WIN_100X_10BPS);
        assertEq(vault.claimableBalance(alice), 100 * U);
    }

    function test_useQueue_winKeepsStakeAndQueuesProfit() public {
        _fund(alice, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        uint256 q = vault.queuedOf(alice);
        _settle(ALICE_PK, _order(alice, true, 100, q, true), P0, _up(10));
        uint256 p2 = (q * 0.1e18) / 1.02e18;
        assertEq(vault.queuedOf(alice), q + p2);
        assertEq(vault.queueLength(), 2);
        assertEq(vault.claimableBalance(alice), 100 * U);

        PayoutVault.Order memory o = _order(alice, true, 1, q + p2 + 1, true);
        vm.expectRevert(PayoutVault.InsufficientQueue.selector);
        this.settleExt(ALICE_PK, o, P0, _up(10));
    }

    // ───────────── risk guards ─────────────

    function test_marginCapFollowsPool() public {
        _setBootstrapCap(25 * U);
        _fund(alice, 1_000 * U);
        assertEq(vault.marginCap(), 25 * U);
        PayoutVault.Order memory o = _order(alice, true, 1, 26 * U, false);
        vm.expectRevert(PayoutVault.MarginTooLarge.selector);
        this.settleExt(ALICE_PK, o, P0, P0);

        usdc.mint(address(this), 10_000 * U);
        usdc.approve(address(vault), 10_000 * U);
        vault.fundPool(2_000 * U);
        assertEq(vault.marginCap(), 100 * U);
        vault.fundPool(8_000 * U);
        assertEq(vault.marginCap(), 250 * U);
        o = _order(alice, true, 1, 251 * U, false);
        vm.expectRevert(PayoutVault.MarginTooLarge.selector);
        this.settleExt(ALICE_PK, o, P0, P0);
    }

    function test_queueLiabilityGuard() public {
        vault.setRiskParams(100, 250 * U, 250 * U, 500, 0.2e18, 5, 0.1e18, 5 * U);
        _fund(alice, 200 * U);
        _play(ALICE_PK, true, 100, 100 * U, _up(10)); // queues 9.8 > 5
        PayoutVault.Order memory o = _order(alice, true, 100, 100 * U, false);
        vm.expectRevert(PayoutVault.QueueFull.selector);
        this.settleExt(ALICE_PK, o, P0, _up(10));
    }

    function test_pauseStopsSettlementButNotExits() public {
        _fund(alice, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        vault.pause();
        PayoutVault.Order memory o = _order(alice, true, 10, 10 * U, false);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        this.settleExt(ALICE_PK, o, P0, _down(10));

        usdc.mint(address(this), 50 * U);
        usdc.approve(address(vault), 50 * U);
        vault.fundPool(50 * U); // queue keeps paying while paused
        vm.prank(alice);
        vault.withdraw(100 * U + WIN_100X_10BPS);
        vault.unpause();
        _assertSolvent();
    }

    function test_adminOnly() public {
        vm.startPrank(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.pause();
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.setSigner(alice);
        vm.expectRevert(abi.encodeWithSelector(Ownable.OwnableUnauthorizedAccount.selector, alice));
        vault.setRiskParams(100, 250 * U, 25 * U, 500, 0, 5, 0.1e18, 0);
        vm.stopPrank();

        vm.expectRevert(PayoutVault.BadParam.selector);
        vault.setRiskParams(101, 250 * U, 25 * U, 500, 0.2e18, 5, 0.1e18, 0);
        vm.expectRevert(PayoutVault.BadParam.selector);
        vault.setRiskParams(100, 250 * U, 25 * U, 500, 100.1e18, 5, 0.1e18, 0);
        vm.expectRevert(PayoutVault.BadParam.selector);
        vault.setWithdrawDelay(8 days);
    }

    // ───────────── buyback & burn ─────────────

    function _setupBuyback() internal returns (MockSwapAdapter adapter) {
        vault.setSafetyReserve(50 * U);
        _fund(carol, 100 * U);
        _play(CAROL_PK, true, 100, 100 * U, _down(500)); // pool = 100, carol mined 10 tokens
        adapter = new MockSwapAdapter(IERC20(address(usdc)), IERC20(address(token)), 0.1e18);
        vm.prank(carol);
        token.transfer(address(adapter), 10e18);
        vault.setSwapAdapter(ISwapAdapter(address(adapter)));
    }

    function test_buybackAndBurn() public {
        _setupBuyback();
        assertEq(vault.buybackable(), 50 * U);
        uint256 supplyBefore = token.totalSupply();

        uint256 burned = vault.buybackAndBurn(50 * U, 5e18);
        assertEq(burned, 5e18);
        assertEq(token.totalSupply(), supplyBefore - 5e18);
        assertEq(token.totalBurned(), 5e18);
        assertEq(vault.totalBurned(), 5e18);
        assertEq(vault.totalBuybackUsdc(), 50 * U);
        assertEq(vault.poolBalance(), 50 * U); // reserve untouched
        assertEq(vault.buybackable(), 0);
        assertEq(usdc.allowance(address(vault), address(vault.swapAdapter())), 0);
        _assertSolvent();

        vm.expectRevert(PayoutVault.ExceedsBuybackable.selector);
        vault.buybackAndBurn(1, 0);
    }

    function test_buyback_authorization() public {
        _setupBuyback();
        vm.prank(alice);
        vm.expectRevert(PayoutVault.NotAuthorized.selector);
        vault.buybackAndBurn(10 * U, 0);

        vault.setKeeper(bob);
        vm.prank(bob);
        vault.buybackAndBurn(10 * U, 1e18);

        vault.setPublicBuyback(true);
        vm.prank(alice);
        vault.buybackAndBurn(10 * U, 1e18);
        assertEq(vault.totalBurned(), 2e18);
    }

    function test_buyback_slippageAndMissingAdapter() public {
        _setupBuyback();
        vm.expectRevert(bytes("slippage"));
        vault.buybackAndBurn(50 * U, 6e18);

        vault.setSwapAdapter(ISwapAdapter(address(0)));
        vm.expectRevert(PayoutVault.NoSwapAdapter.selector);
        vault.buybackAndBurn(50 * U, 0);
    }

    function test_buyback_blockedWhileQueueOutstanding() public {
        vault.setSafetyReserve(0);
        _fund(alice, 100 * U);
        _fund(carol, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        _play(CAROL_PK, false, 50, 100 * U, _up(10)); // 5 USDC straight to alice
        assertGt(vault.totalQueued(), 0);
        assertEq(vault.buybackable(), 0);
        MockSwapAdapter adapter = new MockSwapAdapter(IERC20(address(usdc)), IERC20(address(token)), 0.1e18);
        vault.setSwapAdapter(ISwapAdapter(address(adapter)));
        vm.expectRevert(PayoutVault.ExceedsBuybackable.selector);
        vault.buybackAndBurn(1, 0);
    }

    // ───────────── reward mining ─────────────

    function test_rewardVestsWhenConfigured() public {
        token.setVestingDuration(30 days);
        _fund(alice, 100 * U);
        _play(ALICE_PK, true, 100, 100 * U, _down(500));
        assertEq(token.balanceOf(alice), 0);
        assertEq(token.lockedOf(alice), 10e18);
        vm.warp(block.timestamp + 15 days);
        token.release(alice);
        assertEq(token.balanceOf(alice), 5e18);
    }

    function test_statsAccumulate() public {
        _fund(alice, 300 * U);
        _play(ALICE_PK, true, 100, 100 * U, _down(500));
        _play(ALICE_PK, true, 100, 100 * U, _up(10));
        assertEq(vault.totalVolume(), 200 * U);
        assertEq(vault.totalLosses(), 100 * U);
        assertEq(vault.totalProfits(), WIN_100X_10BPS);
        assertEq(vault.positionsSettled(), 2);
    }
}
