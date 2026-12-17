import type { Hex } from 'viem';

/** OPEN: accepting orders. PAUSED: outside regular hours. HALTED: fail-closed anomaly. */
export type EngineState = 'OPEN' | 'PAUSED' | 'HALTED';

export type HaltReason =
  | 'MARKET_CLOSED'
  | 'CIRCUIT_BREAKER'
  | 'FEED_A_STALE'
  | 'FEED_B_STALE'
  | 'FEED_A_MISSING'
  | 'FEED_B_MISSING'
  | 'DEVIATION'
  | 'CONFIDENCE'
  | 'BAD_PRICE';

export interface Tick {
  /** Unix ms (engine receive time). */
  ts: number;
  /** Price, 8dp. */
  price: bigint;
  /** Confidence interval, 8dp (Pyth only). */
  conf?: bigint;
}

/** GET /status and each SSE `status` event. Bigints are decimal strings. */
export interface EngineStatus {
  state: EngineState;
  reasons: HaltReason[];
  ts: number;
  symbol: 'NVDA';
  /** Aggregated price (8dp), null when unavailable. */
  price: string | null;
  feedA: string | null;
  feedB: string | null;
  deviationBps: number | null;
  confBps: number | null;
  marketOpen: boolean;
  chainId: number;
  vault: string;
  signer: string;
}

/** POST /order body. */
export interface OrderRequest {
  order: {
    user: string;
    isLong: boolean;
    leverage: number;
    margin: string;
    useQueue: boolean;
    nonce: string;
    deadline: string;
  };
  /** EIP-712 signature by the user or one of their session keys. */
  signature: Hex;
}

/** POST /order response. */
export type OrderResponse =
  | {
      ok: true;
      orderHash: Hex;
      entryPrice: string;
      exitPrice: string;
      orderTime: number;
      settleTime: number;
      win: boolean;
      profit: string;
      loss: string;
      engineSignature: Hex;
      /** Settlement tx hash when the engine relays on-chain. */
      txHash?: Hex;
    }
  | { ok: false; error: string; state?: EngineState; reasons?: HaltReason[] };
