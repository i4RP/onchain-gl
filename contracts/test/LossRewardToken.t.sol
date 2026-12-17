// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {LossRewardToken} from "../src/LossRewardToken.sol";

contract LossRewardTokenTest is Test {
    LossRewardToken internal token;
    address internal user = address(0xA11CE);
    uint64 internal constant D = 30 days;

    function setUp() public {
        vm.warp(1_800_000_000);
        token = new LossRewardToken("IBEX Loss Reward", "IBEXP", 1_000e18, D, address(this));
        token.setMinter(address(this));
    }

    function test_startsWithZeroSupply() public view {
        assertEq(token.totalSupply(), 0);
        assertEq(token.cap(), 1_000e18);
    }

    function test_onlyMinterMints() public {
        vm.prank(user);
        vm.expectRevert(LossRewardToken.NotMinter.selector);
        token.mintReward(user, 1e18);
    }

    function test_linearVesting() public {
        token.mintReward(user, 300e18);
        assertEq(token.balanceOf(user), 0);
        assertEq(token.lockedOf(user), 300e18);
        assertEq(token.releasable(user), 0);

        vm.warp(block.timestamp + 10 days);
        assertEq(token.releasable(user), 100e18);
        assertEq(token.release(user), 100e18);
        assertEq(token.balanceOf(user), 100e18);
        assertEq(token.lockedOf(user), 200e18);

        vm.warp(block.timestamp + 20 days);
        assertEq(token.releasable(user), 200e18);
        token.release(user);
        assertEq(token.balanceOf(user), 300e18);
        assertEq(token.lockedOf(user), 0);
        assertEq(token.balanceOf(address(token)), 0);
    }

    function test_newGrantReschedulesToWeightedEnd() public {
        token.mintReward(user, 300e18);
        vm.warp(block.timestamp + 15 days);
        // 150 vested is released; 150 (15d left) + 150 (30d) => 22.5d
        token.mintReward(user, 150e18);
        assertEq(token.balanceOf(user), 150e18);
        (uint128 locked, uint64 start, uint64 end) = token.vestingOf(user);
        assertEq(locked, 300e18);
        assertEq(start, block.timestamp);
        assertEq(end - start, 22 days + 12 hours);
        vm.warp(end);
        token.release(user);
        assertEq(token.balanceOf(user), 450e18);
    }

    function test_instantWhenDurationZero() public {
        token.setVestingDuration(0);
        assertEq(token.mintReward(user, 5e18), 5e18);
        assertEq(token.balanceOf(user), 5e18);
        assertEq(token.lockedOf(user), 0);
    }

    function test_capClipsInsteadOfReverting() public {
        assertEq(token.mintReward(user, 900e18), 900e18);
        assertEq(token.mintReward(user, 500e18), 100e18);
        assertEq(token.mintReward(user, 1e18), 0);
        assertEq(token.totalSupply(), 1_000e18);
    }

    function test_burnDoesNotReopenCap() public {
        token.setVestingDuration(0);
        token.mintReward(user, 1_000e18);
        vm.prank(user);
        token.burn(400e18);
        assertEq(token.totalBurned(), 400e18);
        assertEq(token.totalSupply(), 600e18);
        assertEq(token.mintReward(user, 1e18), 0);
    }

    function testFuzz_vestingNeverOverpays(uint96 a, uint96 b, uint32 dt1, uint32 dt2) public {
        a = uint96(bound(a, 1, 400e18));
        b = uint96(bound(b, 1, 400e18));
        token.mintReward(user, a);
        vm.warp(block.timestamp + bound(dt1, 0, 60 days));
        token.mintReward(user, b);
        vm.warp(block.timestamp + bound(dt2, 0, 60 days));
        token.release(user);
        assertEq(token.balanceOf(user) + token.lockedOf(user), uint256(a) + b);
        assertEq(token.balanceOf(address(token)), token.lockedOf(user));
        vm.warp(block.timestamp + 61 days);
        token.release(user);
        assertEq(token.balanceOf(user), uint256(a) + b);
    }
}
