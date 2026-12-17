// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {ISwapAdapter} from "../../src/ISwapAdapter.sol";

/// @notice Fixed-rate swap: holds an inventory of reward tokens and sells them for USDC.
contract MockSwapAdapter is ISwapAdapter {
    IERC20 public immutable usdc;
    IERC20 public immutable token;
    /// @dev reward tokens (18dp) per 1 USDC (1e6)
    uint256 public rate;

    constructor(IERC20 usdc_, IERC20 token_, uint256 rate_) {
        usdc = usdc_;
        token = token_;
        rate = rate_;
    }

    function setRate(uint256 rate_) external {
        rate = rate_;
    }

    function swapUsdcForToken(uint256 usdcAmount, uint256 minTokensOut) external returns (uint256 out) {
        out = (usdcAmount * rate) / 1e6;
        require(out >= minTokensOut, "slippage");
        usdc.transferFrom(msg.sender, address(this), usdcAmount);
        token.transfer(msg.sender, out);
    }
}
