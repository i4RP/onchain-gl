// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

/// @notice Pluggable USDC -> reward-token swap used by `PayoutVault.buybackAndBurn`.
interface ISwapAdapter {
    /// @dev Pulls `usdcAmount` USDC from msg.sender (which has approved the adapter) and
    ///      sends at least `minTokensOut` reward tokens back to msg.sender.
    function swapUsdcForToken(uint256 usdcAmount, uint256 minTokensOut) external returns (uint256 tokensOut);
}
