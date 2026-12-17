// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ISwapAdapter} from "../ISwapAdapter.sol";

interface ISwapRouter02 {
    struct ExactInputSingleParams {
        address tokenIn;
        address tokenOut;
        uint24 fee;
        address recipient;
        uint256 amountIn;
        uint256 amountOutMinimum;
        uint160 sqrtPriceLimitX96;
    }

    function exactInputSingle(ExactInputSingleParams calldata params) external payable returns (uint256 amountOut);
}

/// @title UniswapV3BuybackAdapter — minimal SwapRouter02 single-hop adapter.
/// @notice UNAUDITED and not covered by fork tests. The caller must pass a sane `minTokensOut`.
contract UniswapV3BuybackAdapter is ISwapAdapter {
    using SafeERC20 for IERC20;

    ISwapRouter02 public immutable router;
    IERC20 public immutable usdc;
    address public immutable token;
    uint24 public immutable fee;

    constructor(ISwapRouter02 router_, IERC20 usdc_, address token_, uint24 fee_) {
        router = router_;
        usdc = usdc_;
        token = token_;
        fee = fee_;
    }

    function swapUsdcForToken(uint256 usdcAmount, uint256 minTokensOut) external returns (uint256 tokensOut) {
        usdc.safeTransferFrom(msg.sender, address(this), usdcAmount);
        usdc.forceApprove(address(router), usdcAmount);
        tokensOut = router.exactInputSingle(
            ISwapRouter02.ExactInputSingleParams({
                tokenIn: address(usdc),
                tokenOut: token,
                fee: fee,
                recipient: msg.sender,
                amountIn: usdcAmount,
                amountOutMinimum: minTokensOut,
                sqrtPriceLimitX96: 0
            })
        );
    }
}
