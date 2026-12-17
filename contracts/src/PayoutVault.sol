// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {ECDSA} from "@openzeppelin/contracts/utils/cryptography/ECDSA.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";

import {PayoutMath} from "./PayoutMath.sol";
import {LossRewardToken} from "./LossRewardToken.sol";
import {ISwapAdapter} from "./ISwapAdapter.sol";

/// @title PayoutVault — IBEX: NVDA 250ms payout game with a zero-seed FIFO payout queue.
/// @notice UNAUDITED. Experimental software, not financial advice. Use at your own risk.
///
/// Accounting (mirrors `shared/src/vaultModel.ts`):
///  - `claimableBalance[user]` + pending withdrawals are fully funded user money.
///  - `poolBalance` is the house pool. It may start at zero.
///  - Queue entries are unfunded IOUs, paid head-first out of `poolBalance` only.
///  Solvency invariant: usdc.balanceOf(this) >= totalUserFunds + poolBalance.
///
/// Trust model: the engine `signer` attests P0/P1. A position settles only with BOTH the
/// user's (or their session key's) EIP-712 order signature and the engine's settlement signature.
contract PayoutVault is Ownable2Step, Pausable, ReentrancyGuard, EIP712 {
    using SafeERC20 for IERC20;

    // ───────────────────────── types ─────────────────────────

    struct Order {
        address user;
        bool isLong;
        uint32 leverage;
        uint128 margin;
        bool useQueue; // stake comes from the user's unpaid queue balance
        uint64 nonce;
        uint64 deadline; // unix seconds
    }

    struct Settlement {
        bytes32 orderHash; // EIP-712 digest of the order
        uint64 entryPrice; // P0, 8dp
        uint64 exitPrice; // P1, 8dp
        uint64 orderTime; // t_order, unix ms
        uint64 settleTime; // t_order + settleDelayMs, unix ms
    }

    struct QueueEntry {
        address user;
        uint256 amount; // gross unpaid amount (before the owner's queueDebt is netted)
    }

    struct PendingWithdrawal {
        uint128 amount;
        uint64 readyAt;
    }

    bytes32 public constant ORDER_TYPEHASH = keccak256(
        "Order(address user,bool isLong,uint32 leverage,uint128 margin,bool useQueue,uint64 nonce,uint64 deadline)"
    );
    bytes32 public constant SETTLEMENT_TYPEHASH = keccak256(
        "Settlement(bytes32 orderHash,uint64 entryPrice,uint64 exitPrice,uint64 orderTime,uint64 settleTime)"
    );

    /// @notice Queue entries processed automatically after each settlement / pool funding.
    uint256 public constant SETTLE_QUEUE_ITERS = 8;
    /// @notice Tolerated clock skew between the engine and the chain, in seconds.
    uint256 public constant MAX_FUTURE_SKEW = 30;
    uint256 private constant USDC_UNIT = 1e6;

    // ───────────────────────── immutables / roles ─────────────────────────

    IERC20 public immutable usdc;
    LossRewardToken public immutable rewardToken;

    /// @notice Engine key that attests settlement prices.
    address public signer;
    /// @notice Extra address allowed to run buybacks.
    address public keeper;
    bool public publicBuyback;
    ISwapAdapter public swapAdapter;

    // ───────────────────────── risk config ─────────────────────────

    uint32 public maxLeverage = 100;
    uint256 public maxMargin = 250e6;
    uint256 public bootstrapMarginCap = 25e6;
    uint256 public maxMarginPoolBps = 500;
    uint256 public houseEdgeWad = 0.2e18;
    uint256 public maxProfitMult = 5;
    /// @notice Reward tokens (18dp) minted per 1 USDC (1e6) of loss.
    uint256 public rewardPerUsdc = 0.1e18;
    /// @notice New positions are refused while totalQueued exceeds this (0 = unlimited).
    uint256 public maxQueuedLiability = 10_000e6;
    /// @notice USDC kept in the pool that buybacks may never touch.
    uint256 public safetyReserve = 1_000e6;
    uint64 public withdrawDelay;
    uint64 public settleDelayMs = 250;
    uint64 public maxSettlementAge = 120;

    // ───────────────────────── state ─────────────────────────

    /// @notice Funded, withdrawable balance per user.
    mapping(address => uint256) public claimableBalance;
    mapping(address => PendingWithdrawal) public pendingWithdrawal;
    mapping(address => mapping(address => uint64)) public sessionKeyExpiry;
    mapping(bytes32 => bool) public usedOrder;

    uint256 public poolBalance;
    /// @notice Σ claimableBalance + Σ pendingWithdrawal.
    uint256 public totalUserFunds;

    QueueEntry[] private _queue;
    uint256 public queueHead;
    /// @notice Net unpaid queue balance, all users.
    uint256 public totalQueued;
    /// @notice Net unpaid queue balance per user.
    mapping(address => uint256) public queuedOf;
    /// @notice Queue balance already lost as margin; netted lazily at the queue head.
    mapping(address => uint256) public queueDebt;

    uint256 public totalVolume;
    uint256 public totalLosses;
    uint256 public totalProfits;
    uint256 public totalBuybackUsdc;
    uint256 public totalBurned;
    uint256 public positionsSettled;

    // ───────────────────────── events ─────────────────────────

    event Deposited(address indexed user, uint256 amount);
    event WithdrawRequested(address indexed user, uint256 amount, uint64 readyAt);
    event WithdrawCancelled(address indexed user, uint256 amount);
    event Withdrawn(address indexed user, uint256 amount);
    event PoolFunded(address indexed from, uint256 amount);
    event SessionKeySet(address indexed user, address indexed key, uint64 expiry);
    event PositionSettled(
        bytes32 indexed orderHash,
        address indexed user,
        bool isLong,
        uint32 leverage,
        uint256 margin,
        uint64 entryPrice,
        uint64 exitPrice,
        uint256 profit,
        uint256 loss,
        uint256 paidNow,
        uint256 queued,
        uint256 rewardMinted
    );
    event PayoutQueued(uint256 indexed id, address indexed user, uint256 amount);
    event PayoutPaid(uint256 indexed id, address indexed user, uint256 amount);
    event BuybackAndBurn(address indexed caller, uint256 usdcIn, uint256 tokensBurned);
    event SignerSet(address indexed signer);
    event KeeperSet(address indexed keeper);
    event PublicBuybackSet(bool enabled);
    event SwapAdapterSet(address indexed adapter);
    event RiskParamsSet(
        uint32 maxLeverage,
        uint256 maxMargin,
        uint256 bootstrapMarginCap,
        uint256 maxMarginPoolBps,
        uint256 houseEdgeWad,
        uint256 maxProfitMult,
        uint256 rewardPerUsdc,
        uint256 maxQueuedLiability
    );
    event SafetyReserveSet(uint256 reserve);
    event WithdrawDelaySet(uint64 delay);
    event SettlementTimingSet(uint64 settleDelayMs, uint64 maxSettlementAge);

    // ───────────────────────── errors ─────────────────────────

    error ZeroAddress();
    error ZeroAmount();
    error InsufficientBalance();
    error InsufficientQueue();
    error WithdrawDelayActive();
    error NothingPending();
    error NotReady();
    error OrderHashMismatch();
    error OrderUsed();
    error OrderExpired();
    error BadUserSignature();
    error BadEngineSignature();
    error BadSettleTime();
    error SettlementStale();
    error SettlementFromFuture();
    error BadLeverage();
    error ZeroMargin();
    error MarginTooLarge();
    error QueueFull();
    error NotAuthorized();
    error NoSwapAdapter();
    error ExceedsBuybackable();
    error Slippage();
    error BadParam();

    constructor(IERC20 usdc_, LossRewardToken rewardToken_, address owner_, address signer_, uint64 withdrawDelay_)
        Ownable(owner_)
        EIP712("IBEX PayoutVault", "1")
    {
        if (address(usdc_) == address(0) || address(rewardToken_) == address(0) || signer_ == address(0)) {
            revert ZeroAddress();
        }
        if (withdrawDelay_ > 7 days) revert BadParam();
        usdc = usdc_;
        rewardToken = rewardToken_;
        signer = signer_;
        withdrawDelay = withdrawDelay_;
    }

    // ───────────────────────── deposits / withdrawals ─────────────────────────

    function deposit(uint256 amount) external nonReentrant whenNotPaused {
        if (amount == 0) revert ZeroAmount();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        claimableBalance[msg.sender] += amount;
        totalUserFunds += amount;
        emit Deposited(msg.sender, amount);
    }

    /// @notice Instant withdrawal. Only available while `withdrawDelay == 0`.
    function withdraw(uint256 amount) external nonReentrant {
        if (withdrawDelay != 0) revert WithdrawDelayActive();
        if (amount == 0) revert ZeroAmount();
        if (amount > claimableBalance[msg.sender]) revert InsufficientBalance();
        claimableBalance[msg.sender] -= amount;
        totalUserFunds -= amount;
        usdc.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Start (or top up) a delayed withdrawal. The delay stops users from pulling
    ///         funds between signing an order and its settlement landing on-chain.
    function requestWithdraw(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        if (amount > claimableBalance[msg.sender]) revert InsufficientBalance();
        claimableBalance[msg.sender] -= amount;
        PendingWithdrawal storage p = pendingWithdrawal[msg.sender];
        p.amount += uint128(amount);
        p.readyAt = uint64(block.timestamp) + withdrawDelay;
        emit WithdrawRequested(msg.sender, amount, p.readyAt);
    }

    function cancelWithdraw() external nonReentrant {
        PendingWithdrawal storage p = pendingWithdrawal[msg.sender];
        uint256 amount = p.amount;
        if (amount == 0) revert NothingPending();
        delete pendingWithdrawal[msg.sender];
        claimableBalance[msg.sender] += amount;
        emit WithdrawCancelled(msg.sender, amount);
    }

    function completeWithdraw() external nonReentrant {
        PendingWithdrawal storage p = pendingWithdrawal[msg.sender];
        uint256 amount = p.amount;
        if (amount == 0) revert NothingPending();
        if (block.timestamp < p.readyAt) revert NotReady();
        delete pendingWithdrawal[msg.sender];
        totalUserFunds -= amount;
        usdc.safeTransfer(msg.sender, amount);
        emit Withdrawn(msg.sender, amount);
    }

    /// @notice Donate USDC to the house pool (seeding is optional; the pool may start at zero).
    function fundPool(uint256 amount) external nonReentrant {
        if (amount == 0) revert ZeroAmount();
        usdc.safeTransferFrom(msg.sender, address(this), amount);
        poolBalance += amount;
        emit PoolFunded(msg.sender, amount);
        _processQueue(SETTLE_QUEUE_ITERS);
    }

    /// @notice Authorize `key` to sign orders for msg.sender until `expiry` (0 revokes).
    function setSessionKey(address key, uint64 expiry) external {
        if (key == address(0)) revert ZeroAddress();
        sessionKeyExpiry[msg.sender][key] = expiry;
        emit SessionKeySet(msg.sender, key, expiry);
    }

    // ───────────────────────── settlement ─────────────────────────

    /// @notice Settle one position. Anyone may submit; both signatures are required.
    function settlePosition(Order calldata order, bytes calldata userSig, Settlement calldata s, bytes calldata engineSig)
        external
        nonReentrant
        whenNotPaused
    {
        bytes32 orderHash = hashOrder(order);
        if (s.orderHash != orderHash) revert OrderHashMismatch();
        if (usedOrder[orderHash]) revert OrderUsed();
        if (block.timestamp > order.deadline) revert OrderExpired();

        _checkTiming(s);
        if (!_isValidUserSig(order.user, orderHash, userSig)) revert BadUserSignature();
        {
            (address rec, ECDSA.RecoverError err,) = ECDSA.tryRecover(hashSettlement(s), engineSig);
            if (err != ECDSA.RecoverError.NoError || rec != signer) revert BadEngineSignature();
        }

        if (!_isAllowedLeverage(order.leverage)) revert BadLeverage();
        uint256 margin = order.margin;
        if (margin == 0) revert ZeroMargin();
        if (margin > marginCap()) revert MarginTooLarge();
        if (maxQueuedLiability != 0 && totalQueued > maxQueuedLiability) revert QueueFull();

        address user = order.user;
        if (order.useQueue) {
            if (margin > queuedOf[user]) revert InsufficientQueue();
        } else {
            if (margin > claimableBalance[user] + pendingWithdrawal[user].amount) revert InsufficientBalance();
        }

        usedOrder[orderHash] = true;

        (uint256 loss, uint256 profit) = PayoutMath.computeOutcome(
            order.isLong, order.leverage, margin, s.entryPrice, s.exitPrice, houseEdgeWad, maxProfitMult
        );

        totalVolume += margin;
        positionsSettled += 1;
        uint256 paidNow;
        uint256 queued;
        uint256 rewardMinted;

        if (loss > 0) {
            totalLosses += loss;
            if (order.useQueue) {
                _useQueueForMargin(user, loss);
            } else {
                _debitUser(user, loss);
                poolBalance += loss;
            }
            rewardMinted = rewardToken.mintReward(user, (loss * rewardPerUsdc) / USDC_UNIT);
        } else if (profit > 0) {
            totalProfits += profit;
            // FIFO fairness: a new winner never jumps ahead of an existing queue.
            if (totalQueued == 0) {
                paidNow = profit < poolBalance ? profit : poolBalance;
                if (paidNow > 0) {
                    poolBalance -= paidNow;
                    claimableBalance[user] += paidNow;
                    totalUserFunds += paidNow;
                }
            }
            queued = profit - paidNow;
            if (queued > 0) _enqueuePayout(user, queued);
        }

        emit PositionSettled(
            orderHash,
            user,
            order.isLong,
            order.leverage,
            margin,
            s.entryPrice,
            s.exitPrice,
            profit,
            loss,
            paidNow,
            queued,
            rewardMinted
        );
        _processQueue(SETTLE_QUEUE_ITERS);
    }

    /// @notice Pay the FIFO queue head-first out of `poolBalance`. Callable by anyone, even when paused.
    function processQueue(uint256 maxEntries) external nonReentrant returns (uint256 paid) {
        return _processQueue(maxEntries);
    }

    // ───────────────────────── buyback & burn ─────────────────────────

    /// @notice Pool USDC above the safety reserve. Zero while anyone is still queued.
    function buybackable() public view returns (uint256) {
        if (totalQueued > 0) return 0;
        return poolBalance > safetyReserve ? poolBalance - safetyReserve : 0;
    }

    /// @notice Swap surplus pool USDC for the reward token and burn it.
    function buybackAndBurn(uint256 usdcAmount, uint256 minTokensOut) external nonReentrant returns (uint256 burned) {
        if (!publicBuyback && msg.sender != owner() && msg.sender != keeper) revert NotAuthorized();
        ISwapAdapter adapter = swapAdapter;
        if (address(adapter) == address(0)) revert NoSwapAdapter();
        if (usdcAmount == 0) revert ZeroAmount();
        if (usdcAmount > buybackable()) revert ExceedsBuybackable();

        poolBalance -= usdcAmount;
        uint256 usdcBefore = usdc.balanceOf(address(this));
        uint256 tokenBefore = rewardToken.balanceOf(address(this));

        usdc.forceApprove(address(adapter), usdcAmount);
        adapter.swapUsdcForToken(usdcAmount, minTokensOut);
        usdc.forceApprove(address(adapter), 0);

        uint256 spent = usdcBefore - usdc.balanceOf(address(this));
        // Anything the adapter did not pull goes back to the pool.
        poolBalance += usdcAmount - spent;
        burned = rewardToken.balanceOf(address(this)) - tokenBefore;
        if (burned < minTokensOut || burned == 0) revert Slippage();

        rewardToken.burn(burned);
        totalBuybackUsdc += spent;
        totalBurned += burned;
        emit BuybackAndBurn(msg.sender, spent, burned);
    }

    // ───────────────────────── views ─────────────────────────

    /// @notice min(maxMargin, max(bootstrapMarginCap, poolBalance * maxMarginPoolBps)).
    function marginCap() public view returns (uint256) {
        uint256 byPool = (poolBalance * maxMarginPoolBps) / 10_000;
        uint256 floor_ = byPool > bootstrapMarginCap ? byPool : bootstrapMarginCap;
        return floor_ < maxMargin ? floor_ : maxMargin;
    }

    /// @notice Total number of queue entries ever created; live entries are [queueHead, queueLength).
    function queueLength() external view returns (uint256) {
        return _queue.length;
    }

    function queueEntry(uint256 id) external view returns (address user, uint256 amount) {
        QueueEntry storage e = _queue[id];
        return (e.user, e.amount);
    }

    /// @notice EIP-712 digest of an order. Equals `hashOrder` in `shared/src/eip712.ts`.
    function hashOrder(Order calldata o) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(ORDER_TYPEHASH, o.user, o.isLong, o.leverage, o.margin, o.useQueue, o.nonce, o.deadline))
        );
    }

    /// @notice EIP-712 digest of a settlement.
    function hashSettlement(Settlement calldata s) public view returns (bytes32) {
        return _hashTypedDataV4(
            keccak256(abi.encode(SETTLEMENT_TYPEHASH, s.orderHash, s.entryPrice, s.exitPrice, s.orderTime, s.settleTime))
        );
    }

    // ───────────────────────── admin ─────────────────────────

    function pause() external onlyOwner {
        _pause();
    }

    function unpause() external onlyOwner {
        _unpause();
    }

    function setSigner(address signer_) external onlyOwner {
        if (signer_ == address(0)) revert ZeroAddress();
        signer = signer_;
        emit SignerSet(signer_);
    }

    function setKeeper(address keeper_) external onlyOwner {
        keeper = keeper_;
        emit KeeperSet(keeper_);
    }

    function setPublicBuyback(bool enabled) external onlyOwner {
        publicBuyback = enabled;
        emit PublicBuybackSet(enabled);
    }

    function setSwapAdapter(ISwapAdapter adapter) external onlyOwner {
        swapAdapter = adapter;
        emit SwapAdapterSet(address(adapter));
    }

    function setSafetyReserve(uint256 reserve) external onlyOwner {
        safetyReserve = reserve;
        emit SafetyReserveSet(reserve);
    }

    function setWithdrawDelay(uint64 delay) external onlyOwner {
        if (delay > 7 days) revert BadParam();
        withdrawDelay = delay;
        emit WithdrawDelaySet(delay);
    }

    function setSettlementTiming(uint64 settleDelayMs_, uint64 maxSettlementAge_) external onlyOwner {
        if (settleDelayMs_ == 0 || settleDelayMs_ > 60_000) revert BadParam();
        if (maxSettlementAge_ == 0 || maxSettlementAge_ > 1 hours) revert BadParam();
        settleDelayMs = settleDelayMs_;
        maxSettlementAge = maxSettlementAge_;
        emit SettlementTimingSet(settleDelayMs_, maxSettlementAge_);
    }

    function setRiskParams(
        uint32 maxLeverage_,
        uint256 maxMargin_,
        uint256 bootstrapMarginCap_,
        uint256 maxMarginPoolBps_,
        uint256 houseEdgeWad_,
        uint256 maxProfitMult_,
        uint256 rewardPerUsdc_,
        uint256 maxQueuedLiability_
    ) external onlyOwner {
        if (maxLeverage_ == 0 || maxLeverage_ > 100) revert BadParam();
        if (maxMargin_ == 0 || maxMargin_ > type(uint128).max) revert BadParam();
        if (bootstrapMarginCap_ > maxMargin_) revert BadParam();
        if (maxMarginPoolBps_ > 10_000) revert BadParam();
        if (houseEdgeWad_ > 100e18) revert BadParam();
        if (maxProfitMult_ == 0 || maxProfitMult_ > 100) revert BadParam();
        if (rewardPerUsdc_ > 1_000e18) revert BadParam();
        maxLeverage = maxLeverage_;
        maxMargin = maxMargin_;
        bootstrapMarginCap = bootstrapMarginCap_;
        maxMarginPoolBps = maxMarginPoolBps_;
        houseEdgeWad = houseEdgeWad_;
        maxProfitMult = maxProfitMult_;
        rewardPerUsdc = rewardPerUsdc_;
        maxQueuedLiability = maxQueuedLiability_;
        emit RiskParamsSet(
            maxLeverage_,
            maxMargin_,
            bootstrapMarginCap_,
            maxMarginPoolBps_,
            houseEdgeWad_,
            maxProfitMult_,
            rewardPerUsdc_,
            maxQueuedLiability_
        );
    }

    // ───────────────────────── internals ─────────────────────────

    function _checkTiming(Settlement calldata s) internal view {
        if (s.settleTime != s.orderTime + settleDelayMs) revert BadSettleTime();
        uint256 settleSec = s.settleTime / 1000;
        if (settleSec > block.timestamp + MAX_FUTURE_SKEW) revert SettlementFromFuture();
        if (block.timestamp > settleSec + maxSettlementAge) revert SettlementStale();
    }

    function _isAllowedLeverage(uint32 l) internal view returns (bool) {
        if (l > maxLeverage) return false;
        return l == 1 || l == 2 || l == 5 || l == 10 || l == 25 || l == 50 || l == 100;
    }

    /// @dev Valid when signed by the user (EOA or ERC-1271 wallet) or by a live session key.
    function _isValidUserSig(address user, bytes32 digest, bytes calldata sig) internal view returns (bool) {
        (address rec, ECDSA.RecoverError err,) = ECDSA.tryRecover(digest, sig);
        if (err == ECDSA.RecoverError.NoError && rec != address(0)) {
            if (rec == user) return true;
            if (sessionKeyExpiry[user][rec] >= block.timestamp) return true;
        }
        return user.code.length > 0 && SignatureChecker.isValidERC1271SignatureNow(user, digest, sig);
    }

    /// @dev Take `amount` of funded money from the user: free balance first, then any pending withdrawal.
    function _debitUser(address user, uint256 amount) internal {
        uint256 bal = claimableBalance[user];
        if (bal >= amount) {
            claimableBalance[user] = bal - amount;
        } else {
            claimableBalance[user] = 0;
            pendingWithdrawal[user].amount -= uint128(amount - bal);
        }
        totalUserFunds -= amount;
    }

    /// @dev A loss staked from the queue cancels a pool liability; no USDC moves.
    function _useQueueForMargin(address user, uint256 loss) internal {
        queuedOf[user] -= loss;
        queueDebt[user] += loss;
        totalQueued -= loss;
    }

    function _enqueuePayout(address user, uint256 amount) internal {
        _queue.push(QueueEntry({user: user, amount: amount}));
        queuedOf[user] += amount;
        totalQueued += amount;
        emit PayoutQueued(_queue.length - 1, user, amount);
    }

    function _processQueue(uint256 maxEntries) internal returns (uint256 paid) {
        uint256 head = queueHead;
        uint256 len = _queue.length;
        uint256 pool = poolBalance;
        uint256 steps;
        while (head < len && steps < maxEntries) {
            unchecked {
                ++steps;
            }
            QueueEntry storage e = _queue[head];
            address user = e.user;
            uint256 amount = e.amount;

            uint256 debt = queueDebt[user];
            if (debt > 0 && amount > 0) {
                uint256 c = debt < amount ? debt : amount;
                amount -= c;
                queueDebt[user] = debt - c;
                e.amount = amount;
            }
            if (amount == 0) {
                ++head;
                continue;
            }
            uint256 pay = amount < pool ? amount : pool;
            if (pay == 0) break;

            e.amount = amount - pay;
            pool -= pay;
            claimableBalance[user] += pay;
            queuedOf[user] -= pay;
            paid += pay;
            emit PayoutPaid(head, user, pay);
            if (pay == amount) ++head;
            else break;
        }
        queueHead = head;
        if (paid > 0) {
            poolBalance = pool;
            totalQueued -= paid;
            totalUserFunds += paid;
        }
    }
}
