// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {PayoutVault} from "../src/PayoutVault.sol";
import {LossRewardToken} from "../src/LossRewardToken.sol";
import {MockUSDC} from "../src/mocks/MockUSDC.sol";

contract Handler is Test {
    uint256 internal constant SIGNER_PK = 0x51697E2;
    uint64 internal constant P0 = 100e8;
    PayoutVault public vault;
    MockUSDC public usdc;
    uint256[4] public pks = [uint256(0xA1), 0xB2, 0xC3, 0xD4];
    uint64 internal nonce;
    uint256 public settled;
    uint256 public queueStakes;

    constructor(PayoutVault vault_, MockUSDC usdc_) {
        vault = vault_;
        usdc = usdc_;
    }

    function actor(uint256 i) public view returns (address) {
        return vm.addr(pks[i % 4]);
    }

    function deposit(uint256 who, uint256 amount) external {
        address a = actor(who);
        amount = bound(amount, 1, 500e6);
        usdc.mint(a, amount);
        vm.startPrank(a);
        usdc.approve(address(vault), amount);
        vault.deposit(amount);
        vm.stopPrank();
    }

    function requestWithdraw(uint256 who, uint256 amount) external {
        address a = actor(who);
        uint256 bal = vault.claimableBalance(a);
        if (bal == 0) return;
        vm.prank(a);
        vault.requestWithdraw(bound(amount, 1, bal));
    }

    function completeWithdraw(uint256 who, uint256 dt) external {
        vm.warp(block.timestamp + bound(dt, 0, 90));
        vm.prank(actor(who));
        try vault.completeWithdraw() {} catch {}
    }

    function cancelWithdraw(uint256 who) external {
        vm.prank(actor(who));
        try vault.cancelWithdraw() {} catch {}
    }

    function fundPool(uint256 amount) external {
        amount = bound(amount, 1, 50e6);
        usdc.mint(address(this), amount);
        usdc.approve(address(vault), amount);
        vault.fundPool(amount);
    }

    function processQueue(uint256 n) external {
        vault.processQueue(bound(n, 0, 20));
    }

    function settle(uint256 who, bool isLong, uint256 levIdx, uint256 margin, uint256 moveBps, bool up, bool useQueue)
        external
    {
        uint256 pk = pks[who % 4];
        address a = vm.addr(pk);
        uint32[7] memory levs = [uint32(1), 2, 5, 10, 25, 50, 100];
        uint256 avail = useQueue
            ? vault.queuedOf(a)
            : vault.claimableBalance(a) + _pending(a);
        uint256 cap = vault.marginCap();
        if (avail > cap) avail = cap;
        if (avail == 0) return;
        moveBps = bound(moveBps, 0, 300);
        uint64 exit_ = up ? uint64(P0 + (uint256(P0) * moveBps) / 10_000) : uint64(P0 - (uint256(P0) * moveBps) / 10_000);

        PayoutVault.Order memory o = PayoutVault.Order({
            user: a,
            isLong: isLong,
            leverage: levs[levIdx % 7],
            margin: uint128(bound(margin, 1, avail)),
            useQueue: useQueue,
            nonce: ++nonce,
            deadline: uint64(block.timestamp + 60)
        });
        uint64 t = uint64(block.timestamp * 1000);
        PayoutVault.Settlement memory s = PayoutVault.Settlement(vault.hashOrder(o), P0, exit_, t - 250, t);
        vault.settlePosition(o, _sign(pk, s.orderHash), s, _sign(SIGNER_PK, vault.hashSettlement(s)));
        settled++;
        if (useQueue) queueStakes++;
    }

    function _pending(address a) internal view returns (uint256 amt) {
        (amt,) = vault.pendingWithdrawal(a);
    }

    function _sign(uint256 pk, bytes32 digest) internal pure returns (bytes memory) {
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(pk, digest);
        return abi.encodePacked(r, s, v);
    }
}

contract InvariantTest is StdInvariant, Test {
    MockUSDC internal usdc;
    LossRewardToken internal token;
    PayoutVault internal vault;
    Handler internal handler;

    function setUp() public {
        vm.warp(1_800_000_000);
        usdc = new MockUSDC();
        token = new LossRewardToken("IBEX Loss Reward", "IBEXP", 1_000e18, 30 days, address(this));
        vault = new PayoutVault(IERC20(address(usdc)), token, address(this), vm.addr(0x51697E2), 60);
        token.setMinter(address(vault));
        vault.setRiskParams(100, 250e6, 250e6, 500, 0.2e18, 5, 0.1e18, 0);
        handler = new Handler(vault, usdc);
        targetContract(address(handler));
    }

    /// USDC held always covers every funded balance plus the pool, exactly.
    function invariant_solvency() public view {
        assertEq(usdc.balanceOf(address(vault)), vault.totalUserFunds() + vault.poolBalance());
    }

    function invariant_userFundsSumMatches() public view {
        uint256 sum;
        for (uint256 i; i < 4; i++) {
            address a = handler.actor(i);
            (uint128 pending,) = vault.pendingWithdrawal(a);
            sum += vault.claimableBalance(a) + pending;
        }
        assertEq(sum, vault.totalUserFunds());
    }

    function invariant_queueAccounting() public view {
        uint256 net;
        uint256 debt;
        for (uint256 i; i < 4; i++) {
            address a = handler.actor(i);
            net += vault.queuedOf(a);
            debt += vault.queueDebt(a);
        }
        assertEq(net, vault.totalQueued());
        uint256 gross;
        for (uint256 id = vault.queueHead(); id < vault.queueLength(); id++) {
            (, uint256 amount) = vault.queueEntry(id);
            gross += amount;
        }
        assertEq(gross - debt, vault.totalQueued());
    }

    function invariant_rewardCap() public view {
        assertLe(token.totalMinted(), token.cap());
        assertEq(token.totalSupply(), token.totalMinted() - token.totalBurned());
    }
}
