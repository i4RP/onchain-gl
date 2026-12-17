// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {Test} from "forge-std/Test.sol";
import {PayoutMath} from "../src/PayoutMath.sol";

contract PayoutMathHarness {
    function compute(bool isLong, uint256 lev, uint256 m, uint256 p0, uint256 p1, uint256 k, uint256 mult)
        external
        pure
        returns (uint256, uint256)
    {
        return PayoutMath.computeOutcome(isLong, lev, m, p0, p1, k, mult);
    }
}

contract PayoutMathTest is Test {
    PayoutMathHarness internal h = new PayoutMathHarness();
    uint256 internal constant U = 1e6;
    uint256 internal constant K = 0.2e18;

    function test_flatPriceMovesNothing() public view {
        (uint256 loss, uint256 profit) = h.compute(true, 100, 100 * U, 100e8, 100e8, K, 5);
        assertEq(loss, 0);
        assertEq(profit, 0);
    }

    function test_lossIsLinear() public view {
        (uint256 loss, uint256 profit) = h.compute(true, 10, 100 * U, 100e8, 99e8, K, 5);
        assertEq(loss, 10 * U);
        assertEq(profit, 0);
    }

    function test_lossCappedAtMargin() public view {
        (uint256 loss,) = h.compute(true, 100, 100 * U, 100e8, 98e8, K, 5);
        assertEq(loss, 100 * U);
    }

    function test_profitDampenedByHouseEdge() public view {
        (uint256 loss, uint256 profit) = h.compute(false, 10, 100 * U, 100e8, 99e8, K, 5);
        assertEq(profit, 9_803921);
        assertEq(loss, 0);
    }

    function test_profitCapped() public view {
        (, uint256 profit) = h.compute(true, 100, 100 * U, 100e8, 120e8, 0, 5);
        assertEq(profit, 500 * U);
    }

    function test_zeroPriceReverts() public {
        vm.expectRevert(PayoutMath.BadPrice.selector);
        h.compute(true, 1, U, 0, 1, K, 5);
    }

    /// @dev The same vectors are asserted by shared/test/payout.test.ts.
    function test_matchesSharedVectors() public view {
        string memory json = vm.readFile("../shared/vectors/payout.json");
        uint256 n;
        for (; vm.keyExistsJson(json, _key(n, "margin")); n++) {
            (uint256 loss, uint256 profit) = h.compute(
                vm.parseJsonBool(json, _key(n, "isLong")),
                _u(json, n, "leverage"),
                _u(json, n, "margin"),
                _u(json, n, "entryPrice"),
                _u(json, n, "exitPrice"),
                _u(json, n, "houseEdgeWad"),
                _u(json, n, "maxProfitMult")
            );
            assertEq(loss, _u(json, n, "loss"), "loss");
            assertEq(profit, _u(json, n, "profit"), "profit");
        }
        assertGt(n, 100, "vector count");
    }

    function testFuzz_bounds(bool isLong, uint8 levIdx, uint128 margin, uint64 p0, uint64 p1) public view {
        uint256[7] memory levs = [uint256(1), 2, 5, 10, 25, 50, 100];
        p0 = uint64(bound(p0, 1e6, 1e13));
        p1 = uint64(bound(p1, 1e6, 1e13));
        margin = uint128(bound(margin, 1, 250 * U));
        (uint256 loss, uint256 profit) = h.compute(isLong, levs[levIdx % 7], margin, p0, p1, K, 5);
        assertLe(loss, margin);
        assertLe(profit, uint256(margin) * 5);
        assertTrue(loss == 0 || profit == 0);
    }

    function _key(uint256 i, string memory field) internal pure returns (string memory) {
        return string.concat(".vectors[", vm.toString(i), "].", field);
    }

    function _u(string memory json, uint256 i, string memory field) internal pure returns (uint256) {
        return vm.parseUint(vm.parseJsonString(json, _key(i, field)));
    }
}
