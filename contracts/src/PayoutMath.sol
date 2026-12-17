// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @title PayoutMath — the asymmetric IBEX payout curve.
/// @notice Integer-exact mirror of `shared/src/payout.ts`. Every division truncates.
///         UNAUDITED. Use at your own risk.
library PayoutMath {
    uint256 internal constant WAD = 1e18;

    error BadPrice();

    /// @param isLong      direction of the position
    /// @param leverage    L (plain integer)
    /// @param margin      M in USDC base units
    /// @param entryPrice  P0 (8dp)
    /// @param exitPrice   P1 (8dp)
    /// @param houseEdgeWad k (WAD)
    /// @param maxProfitMult profit cap as a multiple of M
    /// @return loss   USDC moved from the user to the pool (0 on a win)
    /// @return profit USDC owed to the user on top of the margin (0 on a loss)
    function computeOutcome(
        bool isLong,
        uint256 leverage,
        uint256 margin,
        uint256 entryPrice,
        uint256 exitPrice,
        uint256 houseEdgeWad,
        uint256 maxProfitMult
    ) internal pure returns (uint256 loss, uint256 profit) {
        if (entryPrice == 0 || exitPrice == 0) revert BadPrice();
        if (exitPrice == entryPrice) return (0, 0);

        bool up = exitPrice > entryPrice;
        uint256 diff = up ? exitPrice - entryPrice : entryPrice - exitPrice;
        // |raw_return| = L * |delta|, in WAD
        uint256 rawWad = (leverage * diff * WAD) / entryPrice;

        if (isLong != up) {
            // raw <= 0: loss = min(M, M * -raw)
            loss = (margin * rawWad) / WAD;
            if (loss > margin) loss = margin;
        } else {
            // raw > 0: profit = min(M * maxMult, M * raw / (1 + k * raw))
            uint256 denom = WAD + (houseEdgeWad * rawWad) / WAD;
            profit = (margin * rawWad) / denom;
            uint256 cap = margin * maxProfitMult;
            if (profit > cap) profit = cap;
        }
    }
}
