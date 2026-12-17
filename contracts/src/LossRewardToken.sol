// SPDX-License-Identifier: MIT
pragma solidity ^0.8.26;

import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {Ownable, Ownable2Step} from "@openzeppelin/contracts/access/Ownable2Step.sol";

/// @title LossRewardToken — capped ERC-20 mined by losses in the PayoutVault.
/// @notice Zero initial supply. Only the minter (the vault) can mint. Rewards vest
///         linearly over `vestingDuration` (0 = minted straight to the user).
///         UNAUDITED. Use at your own risk.
contract LossRewardToken is ERC20, Ownable2Step {
    struct Vesting {
        uint128 locked; // unreleased tokens held by this contract for the user
        uint64 start;
        uint64 end;
    }

    /// @notice Hard cap on lifetime emissions (burning does not free up room).
    uint256 public immutable cap;
    /// @notice Linear vesting duration for new rewards, in seconds (0 = instant).
    uint64 public vestingDuration;
    address public minter;
    uint256 public totalMinted;
    uint256 public totalBurned;

    mapping(address => Vesting) private _vesting;

    event MinterSet(address indexed minter);
    event VestingDurationSet(uint64 duration);
    event RewardMinted(address indexed user, uint256 amount, uint64 vestingEnd);
    event Released(address indexed user, uint256 amount);

    error NotMinter();
    error ZeroAddress();
    error DurationTooLong();

    constructor(string memory name_, string memory symbol_, uint256 cap_, uint64 vestingDuration_, address owner_)
        ERC20(name_, symbol_)
        Ownable(owner_)
    {
        if (vestingDuration_ > 1460 days) revert DurationTooLong();
        cap = cap_;
        vestingDuration = vestingDuration_;
    }

    // ───────────────────────── admin ─────────────────────────

    function setMinter(address minter_) external onlyOwner {
        if (minter_ == address(0)) revert ZeroAddress();
        minter = minter_;
        emit MinterSet(minter_);
    }

    /// @notice Applies to future rewards only; existing schedules keep their end time.
    function setVestingDuration(uint64 duration) external onlyOwner {
        if (duration > 1460 days) revert DurationTooLong();
        vestingDuration = duration;
        emit VestingDurationSet(duration);
    }

    // ───────────────────────── minting ─────────────────────────

    /// @notice Mint up to `amount` to `user`, clipped to the remaining cap. Never reverts on the cap.
    function mintReward(address user, uint256 amount) external returns (uint256 minted) {
        if (msg.sender != minter) revert NotMinter();
        uint256 room = cap - totalMinted;
        minted = amount > room ? room : amount;
        if (minted == 0) return 0;
        totalMinted += minted;

        uint64 duration = vestingDuration;
        if (duration == 0) {
            _mint(user, minted);
            emit RewardMinted(user, minted, uint64(block.timestamp));
            return minted;
        }

        // Settle what has vested, then re-schedule (unvested + new) to the weighted-average end.
        _release(user);
        Vesting storage v = _vesting[user];
        uint256 remaining = v.locked;
        uint256 remainingTime = v.end > block.timestamp ? v.end - block.timestamp : 0;
        uint256 total = remaining + minted;
        uint256 newDuration = (remaining * remainingTime + minted * duration) / total;
        v.locked = uint128(total);
        v.start = uint64(block.timestamp);
        v.end = uint64(block.timestamp + newDuration);
        _mint(address(this), minted);
        emit RewardMinted(user, minted, v.end);
    }

    // ───────────────────────── vesting ─────────────────────────

    /// @notice Tokens still held in vesting for `user` (vested-but-unreleased included).
    function lockedOf(address user) external view returns (uint256) {
        return _vesting[user].locked;
    }

    /// @notice Tokens `user` can release right now.
    function releasable(address user) public view returns (uint256) {
        Vesting storage v = _vesting[user];
        if (v.locked == 0) return 0;
        if (block.timestamp >= v.end) return v.locked;
        return (uint256(v.locked) * (block.timestamp - v.start)) / (v.end - v.start);
    }

    function vestingOf(address user) external view returns (uint128 locked, uint64 start, uint64 end) {
        Vesting storage v = _vesting[user];
        return (v.locked, v.start, v.end);
    }

    /// @notice Transfer vested tokens to `user`. Callable by anyone.
    function release(address user) external returns (uint256) {
        return _release(user);
    }

    function _release(address user) internal returns (uint256 amount) {
        amount = releasable(user);
        if (amount == 0) return 0;
        Vesting storage v = _vesting[user];
        v.locked -= uint128(amount);
        v.start = uint64(block.timestamp);
        _transfer(address(this), user, amount);
        emit Released(user, amount);
    }

    // ───────────────────────── burning ─────────────────────────

    function burn(uint256 amount) external {
        _burn(msg.sender, amount);
        totalBurned += amount;
    }
}
