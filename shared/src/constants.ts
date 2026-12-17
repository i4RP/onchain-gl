/** Fixed-point conventions shared by contracts, engine and web. */
export const WAD = 10n ** 18n;
/** Prices are unsigned integers with 8 decimals (Pyth convention). */
export const PRICE_DECIMALS = 8;
export const PRICE_SCALE = 10n ** 8n;
/** USDC has 6 decimals. */
export const USDC_DECIMALS = 6;
export const USDC = 10n ** 6n;
export const TOKEN_DECIMALS = 18;

export const SYMBOL = 'NVDA' as const;
export const PYTH_NVDA_FEED_ID =
  '0xb1073854ed24cbc755dc527418f52b7d271f6cc967bbf8d8129112b18860a593' as const;

export const LEVERAGES = [1, 2, 5, 10, 25, 50, 100] as const;
export type Leverage = (typeof LEVERAGES)[number];

/** Delay between order acceptance and the settlement price, in ms. */
export const SETTLE_DELAY_MS = 250;

/** Queue entries processed automatically after each settlement. */
export const SETTLE_QUEUE_ITERS = 8;

export interface RiskConfig {
  maxLeverage: number;
  /** Absolute margin cap per position (USDC, 6dp). */
  maxMargin: bigint;
  /** Margin cap while the pool is still small (USDC, 6dp). */
  bootstrapMarginCap: bigint;
  /** Margin cap as a share of poolBalance, in bps. */
  maxMarginPoolBps: bigint;
  /** House edge coefficient k (WAD). */
  houseEdgeWad: bigint;
  /** Profit cap as a multiple of margin. */
  maxProfitMult: bigint;
  /** Reward tokens (18dp) minted per 1 USDC (1e6) of loss. */
  rewardPerUsdc: bigint;
  /** Reward token supply cap (18dp). */
  rewardCap: bigint;
  /** New positions are refused while totalQueued exceeds this (0 = unlimited). */
  maxQueuedLiability: bigint;
  /** USDC kept in the pool that buybacks may never touch. */
  safetyReserve: bigint;
}

export const DEFAULT_RISK: RiskConfig = {
  maxLeverage: 100,
  maxMargin: 250n * USDC,
  bootstrapMarginCap: 25n * USDC,
  maxMarginPoolBps: 500n,
  houseEdgeWad: (WAD * 20n) / 100n,
  maxProfitMult: 5n,
  rewardPerUsdc: WAD / 10n, // $10 lost => 1 token
  rewardCap: 100_000_000n * WAD,
  maxQueuedLiability: 10_000n * USDC,
  safetyReserve: 1_000n * USDC,
};

export interface GuardConfig {
  /** Max |A-B|/mid between the two feeds, in bps (0.15% = 15). */
  maxDeviationBps: number;
  /** A feed is stale when its newest tick is older than this. */
  maxStalenessMs: number;
  /** Max Pyth conf/price, in bps. */
  maxConfBps: number;
}

export const DEFAULT_GUARD: GuardConfig = {
  maxDeviationBps: 15,
  maxStalenessMs: 2000,
  maxConfBps: 20,
};
