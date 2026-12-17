import { DEFAULT_RISK, SETTLE_QUEUE_ITERS, USDC, type RiskConfig } from './constants';
import { computeOutcome } from './payout';

export interface QueueEntry {
  id: number;
  user: string;
  /** Gross unpaid amount (before the owner's queueDebt is netted). */
  amount: bigint;
}

export interface ModelOrder {
  user: string;
  isLong: boolean;
  leverage: number;
  margin: bigint;
  useQueue: boolean;
}

export interface SettleResult {
  win: boolean;
  profit: bigint;
  loss: bigint;
  /** Part of the profit credited to the claimable balance immediately. */
  paidNow: bigint;
  /** Part of the profit pushed onto the FIFO queue. */
  queued: bigint;
  rewardMinted: bigint;
}

/**
 * Reference model of PayoutVault.sol accounting. Used by the simulator, by the
 * web demo mode, and as an executable spec for the Solidity implementation.
 *
 * Solvency invariant: sum(balances) + poolBalance == USDC held.
 * Queue entries are unfunded IOUs that are only ever paid out of poolBalance.
 */
export class VaultModel {
  poolBalance = 0n;
  totalQueued = 0n;
  queueHead = 0;
  rewardSupply = 0n;
  totalVolume = 0n;
  totalLosses = 0n;
  totalProfits = 0n;
  readonly queue: QueueEntry[] = [];
  readonly balances = new Map<string, bigint>();
  /** Net unpaid queue balance per user. */
  readonly queued = new Map<string, bigint>();
  /** Queue balance already lost as margin, netted lazily at the queue head. */
  readonly queueDebt = new Map<string, bigint>();
  readonly rewards = new Map<string, bigint>();

  constructor(readonly cfg: RiskConfig = DEFAULT_RISK) {}

  balanceOf(u: string) { return this.balances.get(u) ?? 0n; }
  queuedOf(u: string) { return this.queued.get(u) ?? 0n; }
  rewardOf(u: string) { return this.rewards.get(u) ?? 0n; }
  get pendingEntries() { return this.queue.length - this.queueHead; }

  deposit(u: string, amount: bigint) {
    this.balances.set(u, this.balanceOf(u) + amount);
  }

  withdraw(u: string, amount: bigint) {
    if (amount > this.balanceOf(u)) throw new Error('InsufficientBalance');
    this.balances.set(u, this.balanceOf(u) - amount);
  }

  fundPool(amount: bigint) {
    this.poolBalance += amount;
    this.processQueue(SETTLE_QUEUE_ITERS);
  }

  /** min(maxMargin, max(bootstrapCap, pool * bps)). */
  marginCap(): bigint {
    const byPool = (this.poolBalance * this.cfg.maxMarginPoolBps) / 10_000n;
    const floor = byPool > this.cfg.bootstrapMarginCap ? byPool : this.cfg.bootstrapMarginCap;
    return floor < this.cfg.maxMargin ? floor : this.cfg.maxMargin;
  }

  buybackable(): bigint {
    if (this.totalQueued > 0n) return 0n;
    return this.poolBalance > this.cfg.safetyReserve ? this.poolBalance - this.cfg.safetyReserve : 0n;
  }

  settle(o: ModelOrder, entryPrice: bigint, exitPrice: bigint): SettleResult {
    if (o.margin <= 0n) throw new Error('ZeroMargin');
    if (o.leverage > this.cfg.maxLeverage) throw new Error('BadLeverage');
    if (o.margin > this.marginCap()) throw new Error('MarginTooLarge');
    if (this.cfg.maxQueuedLiability > 0n && this.totalQueued > this.cfg.maxQueuedLiability) {
      throw new Error('QueueFull');
    }
    const source = o.useQueue ? this.queuedOf(o.user) : this.balanceOf(o.user);
    if (o.margin > source) throw new Error(o.useQueue ? 'InsufficientQueue' : 'InsufficientBalance');

    const out = computeOutcome({
      isLong: o.isLong,
      leverage: BigInt(o.leverage),
      margin: o.margin,
      entryPrice,
      exitPrice,
      houseEdgeWad: this.cfg.houseEdgeWad,
      maxProfitMult: this.cfg.maxProfitMult,
    });
    this.totalVolume += o.margin;
    let paidNow = 0n;
    let queued = 0n;
    let rewardMinted = 0n;

    if (out.loss > 0n) {
      this.totalLosses += out.loss;
      if (o.useQueue) {
        // Losing an IOU cancels a pool liability; no USDC moves.
        this.queued.set(o.user, this.queuedOf(o.user) - out.loss);
        this.queueDebt.set(o.user, (this.queueDebt.get(o.user) ?? 0n) + out.loss);
        this.totalQueued -= out.loss;
      } else {
        this.balances.set(o.user, this.balanceOf(o.user) - out.loss);
        this.poolBalance += out.loss;
      }
      rewardMinted = (out.loss * this.cfg.rewardPerUsdc) / USDC;
      const room = this.cfg.rewardCap - this.rewardSupply;
      if (rewardMinted > room) rewardMinted = room;
      this.rewardSupply += rewardMinted;
      this.rewards.set(o.user, this.rewardOf(o.user) + rewardMinted);
    } else if (out.profit > 0n) {
      this.totalProfits += out.profit;
      // FIFO fairness: a new winner never jumps ahead of an existing queue.
      if (this.totalQueued === 0n) {
        paidNow = out.profit < this.poolBalance ? out.profit : this.poolBalance;
        this.poolBalance -= paidNow;
        this.balances.set(o.user, this.balanceOf(o.user) + paidNow);
      }
      queued = out.profit - paidNow;
      if (queued > 0n) this.enqueue(o.user, queued);
    }
    this.processQueue(SETTLE_QUEUE_ITERS);
    return { win: out.win, profit: out.profit, loss: out.loss, paidNow, queued, rewardMinted };
  }

  private enqueue(user: string, amount: bigint) {
    this.queue.push({ id: this.queue.length, user, amount });
    this.queued.set(user, this.queuedOf(user) + amount);
    this.totalQueued += amount;
  }

  /** Pay the queue head-first out of poolBalance. Returns USDC paid. */
  processQueue(maxEntries: number): bigint {
    let paid = 0n;
    let steps = 0;
    while (this.queueHead < this.queue.length && steps < maxEntries) {
      steps++;
      const e = this.queue[this.queueHead]!;
      const debt = this.queueDebt.get(e.user) ?? 0n;
      if (debt > 0n) {
        const c = debt < e.amount ? debt : e.amount;
        e.amount -= c;
        this.queueDebt.set(e.user, debt - c);
      }
      if (e.amount === 0n) { this.queueHead++; continue; }
      const pay = e.amount < this.poolBalance ? e.amount : this.poolBalance;
      if (pay === 0n) break;
      e.amount -= pay;
      this.poolBalance -= pay;
      this.balances.set(e.user, this.balanceOf(e.user) + pay);
      this.queued.set(e.user, this.queuedOf(e.user) - pay);
      this.totalQueued -= pay;
      paid += pay;
      if (e.amount === 0n) this.queueHead++;
      else break;
    }
    return paid;
  }

  /** USDC ahead of `user`'s first live entry (queue position for the UI). */
  aheadOf(user: string): bigint {
    let ahead = 0n;
    for (let i = this.queueHead; i < this.queue.length; i++) {
      const e = this.queue[i]!;
      if (e.user === user) return ahead;
      ahead += e.amount;
    }
    return ahead;
  }
}
