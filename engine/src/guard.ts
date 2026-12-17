import { marketStatus, type EngineState, type GuardConfig, type HaltReason, type Tick } from '@ibex/shared';

export interface Evaluation {
  state: EngineState;
  reasons: HaltReason[];
  /** Aggregated price (A+B)/2, 8dp. null when either feed is unusable. */
  price: bigint | null;
  a: Tick | null;
  b: Tick | null;
  deviationBps: number | null;
  confBps: number | null;
}

export interface GuardOptions extends GuardConfig {
  ignoreMarketHours: boolean;
  /** Treat a feed-B tick without `conf` as a confidence failure. */
  requireConf: boolean;
}

/** bps with 2 decimals, computed in integers so it is deterministic. */
function bps(num: bigint, den: bigint): number {
  return Number((num * 1_000_000n) / den) / 100;
}

/**
 * Pure fail-closed decision for time `t` given the ticks visible at `t`.
 * OPEN only when every check passes; anything unknown is HALTED.
 */
export function evaluateGuard(
  t: number,
  a: Tick | undefined,
  b: Tick | undefined,
  breaker: boolean,
  o: GuardOptions,
): Evaluation {
  const reasons: HaltReason[] = [];
  let price: bigint | null = null;
  let deviationBps: number | null = null;
  let confBps: number | null = null;
  try {
    const marketOpen = o.ignoreMarketHours || marketStatus(t).open;
    if (!marketOpen) reasons.push('MARKET_CLOSED');
    if (breaker) reasons.push('CIRCUIT_BREAKER');

    if (!a) reasons.push('FEED_A_MISSING');
    else if (t - a.ts > o.maxStalenessMs) reasons.push('FEED_A_STALE');
    if (!b) reasons.push('FEED_B_MISSING');
    else if (t - b.ts > o.maxStalenessMs) reasons.push('FEED_B_STALE');

    if (a && b) {
      if (a.price <= 0n || b.price <= 0n) {
        reasons.push('BAD_PRICE');
      } else {
        const sum = a.price + b.price;
        const diff = a.price > b.price ? a.price - b.price : b.price - a.price;
        price = sum / 2n;
        // |A-B| / mid  ==  2*|A-B| / (A+B)
        deviationBps = bps(diff * 2n, sum);
        if (diff * 2n * 10_000n > BigInt(o.maxDeviationBps) * sum) reasons.push('DEVIATION');

        if (b.conf === undefined) {
          if (o.requireConf) reasons.push('CONFIDENCE');
        } else if (b.conf < 0n) {
          reasons.push('CONFIDENCE');
        } else {
          confBps = bps(b.conf, b.price);
          if (b.conf * 10_000n > BigInt(o.maxConfBps) * b.price) reasons.push('CONFIDENCE');
        }
      }
    }
  } catch {
    return { state: 'HALTED', reasons: ['BAD_PRICE'], price: null, a: a ?? null, b: b ?? null, deviationBps: null, confBps: null };
  }

  const state: EngineState =
    reasons.length === 0 ? 'OPEN' : reasons.includes('MARKET_CLOSED') ? 'PAUSED' : 'HALTED';
  return { state, reasons, price, a: a ?? null, b: b ?? null, deviationBps, confBps };
}
