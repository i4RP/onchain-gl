import type { EngineState, HaltReason } from '@ibex/shared';

export interface PricePoint {
  ts: number;
  price: number;
}

/** External store for the price stream so 10Hz ticks don't re-render the whole screen. */
export class PriceStore {
  private pts: PricePoint[] = [];
  private subs = new Set<() => void>();
  private last: number | null = null;

  push(p: PricePoint) {
    this.pts.push(p);
    const cutoff = p.ts - 90_000;
    while (this.pts.length > 2 && this.pts[0]!.ts < cutoff) this.pts.shift();
    this.last = p.price;
    this.subs.forEach((f) => f());
  }
  points() {
    return this.pts;
  }
  latest = () => this.last;
  /** Price in effect at `ts` (latest point at or before it). */
  at(ts: number): number | null {
    for (let i = this.pts.length - 1; i >= 0; i--) if (this.pts[i]!.ts <= ts) return this.pts[i]!.price;
    return null;
  }
  subscribe = (f: () => void) => {
    this.subs.add(f);
    return () => {
      this.subs.delete(f);
    };
  };
}

export interface Round {
  id: string;
  /** t_order, unix ms. */
  ts: number;
  settleTs: number;
  isLong: boolean;
  leverage: number;
  margin: number;
  useQueue: boolean;
  entry: number;
  exit: number;
  /** profit − loss, USDC. */
  pnl: number;
  paidNow: number;
  queued: number;
  reward: number;
  txHash?: string;
}

export interface GameConfig {
  leverages: number[];
  maxLeverage: number;
  houseEdge: number;
  maxProfitMult: number;
  /** Reward tokens per 1 USDC lost. */
  rewardPerUsd: number;
  withdrawDelaySec: number;
  symbol: string;
}

export interface GameSnapshot {
  mode: 'demo' | 'live';
  connected: boolean;
  address?: string;
  wrongChain: boolean;
  state: EngineState;
  reasons: HaltReason[];
  marketOpen: boolean;
  /** Free (claimable / withdrawable) balance in the vault. */
  balance: number;
  /** Unpaid FIFO queue balance. */
  queued: number;
  /** USDC queued ahead of the user's first entry, if they have one. */
  ahead: number | null;
  pendingWithdrawal: { amount: number; readyAt: number } | null;
  walletUsdc: number;
  pool: number;
  totalQueued: number;
  queueEntries: number;
  marginCap: number;
  reward: { balance: number; locked: number; releasable: number; supply: number; cap: number; burned: number };
  buybackable: number;
  totalBuybackUsdc: number;
  positions: number;
  cfg: GameConfig;
  rounds: Round[];
  /** An order is between t_order and settlement. */
  busy: boolean;
  /** Live: a session key is registered so orders need no wallet popup. */
  oneTap: boolean;
}

export interface GameActions {
  place(isLong: boolean, leverage: number, margin: number, useQueue: boolean): Promise<Round>;
  deposit(amount: number): Promise<void>;
  withdraw(amount: number): Promise<void>;
  completeWithdraw(): Promise<void>;
  cancelWithdraw(): Promise<void>;
  enableOneTap(): Promise<void>;
  connect(): void;
  disconnect(): void;
  faucet(): Promise<void>;
  releaseRewards(): Promise<void>;
  processQueue(): Promise<void>;
}

export interface Game {
  snap: GameSnapshot;
  prices: PriceStore;
  actions: GameActions;
}

export const REASON_TEXT: Record<HaltReason, string> = {
  MARKET_CLOSED: 'US market is closed',
  CIRCUIT_BREAKER: 'Circuit breaker engaged',
  FEED_A_STALE: 'Primary feed is stale',
  FEED_B_STALE: 'Pyth feed is stale',
  FEED_A_MISSING: 'Primary feed unavailable',
  FEED_B_MISSING: 'Pyth feed unavailable',
  DEVIATION: 'Price feeds disagree',
  CONFIDENCE: 'Pyth confidence too wide',
  BAD_PRICE: 'Invalid price',
};
