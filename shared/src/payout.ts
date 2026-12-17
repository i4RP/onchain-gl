import { WAD } from './constants';

export interface PayoutInput {
  isLong: boolean;
  leverage: bigint;
  /** Margin M in USDC base units. */
  margin: bigint;
  /** P0, 8dp. */
  entryPrice: bigint;
  /** P1, 8dp. */
  exitPrice: bigint;
  /** House edge k (WAD). */
  houseEdgeWad: bigint;
  /** Profit cap multiple. */
  maxProfitMult: bigint;
}

export interface PayoutOutcome {
  /** |L * delta| in WAD. */
  rawWad: bigint;
  /** true when raw_return > 0. */
  win: boolean;
  /** USDC moved from the user to the pool (0 on a win). */
  loss: bigint;
  /** USDC owed to the user on top of the returned margin (0 on a loss). */
  profit: bigint;
}

/**
 * The asymmetric payout curve. Integer-exact mirror of `PayoutMath.sol`:
 * every division truncates, exactly like Solidity.
 *
 *   delta = (P1 - P0) / P0,  raw = ±L * delta
 *   raw <= 0: loss   = min(M, M * -raw)
 *   raw >  0: profit = min(M * maxMult, M * raw / (1 + k * raw))
 */
export function computeOutcome(i: PayoutInput): PayoutOutcome {
  if (i.entryPrice <= 0n || i.exitPrice <= 0n) throw new Error('price must be positive');
  if (i.margin < 0n || i.leverage <= 0n) throw new Error('bad margin/leverage');
  const up = i.exitPrice > i.entryPrice;
  const diff = up ? i.exitPrice - i.entryPrice : i.entryPrice - i.exitPrice;
  const rawWad = (i.leverage * diff * WAD) / i.entryPrice;
  if (diff === 0n) return { rawWad: 0n, win: false, loss: 0n, profit: 0n };

  const win = i.isLong === up;
  if (!win) {
    const l = (i.margin * rawWad) / WAD;
    return { rawWad, win, loss: l > i.margin ? i.margin : l, profit: 0n };
  }
  const denom = WAD + (i.houseEdgeWad * rawWad) / WAD;
  const p = (i.margin * rawWad) / denom;
  const cap = i.margin * i.maxProfitMult;
  return { rawWad, win, loss: 0n, profit: p > cap ? cap : p };
}

/** Float version for charts / previews only. Never use for settlement. */
export function previewOutcome(
  isLong: boolean,
  leverage: number,
  margin: number,
  deltaPct: number,
  k = 0.2,
  maxProfitMult = 5,
): number {
  const raw = (isLong ? 1 : -1) * leverage * (deltaPct / 100);
  if (raw <= 0) return -Math.min(margin, margin * -raw);
  return Math.min(margin * maxProfitMult, (margin * raw) / (1 + k * raw));
}
