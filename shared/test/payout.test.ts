import { describe, expect, it } from 'vitest';
import { computeOutcome, USDC, WAD } from '../src';
import vectors from '../vectors/payout.json';

const base = { houseEdgeWad: WAD / 5n, maxProfitMult: 5n, entryPrice: 100_00000000n };

describe('payout curve', () => {
  it('flat price moves nothing', () => {
    const o = computeOutcome({ ...base, isLong: true, leverage: 100n, margin: 100n * USDC, exitPrice: base.entryPrice });
    expect(o).toMatchObject({ loss: 0n, profit: 0n, win: false });
  });

  it('loss is linear and returns the rest of the margin', () => {
    // long 10x, -1% => raw -10% => lose 10% of margin
    const o = computeOutcome({ ...base, isLong: true, leverage: 10n, margin: 100n * USDC, exitPrice: 99_00000000n });
    expect(o.loss).toBe(10n * USDC);
    expect(o.profit).toBe(0n);
  });

  it('loss is capped at the margin (liquidation)', () => {
    const o = computeOutcome({ ...base, isLong: true, leverage: 100n, margin: 100n * USDC, exitPrice: 98_00000000n });
    expect(o.loss).toBe(100n * USDC);
  });

  it('profit is dampened by the house edge', () => {
    // short 10x, -1% => raw +10% => 100 * 0.1 / (1 + 0.2*0.1) = 9.803921
    const o = computeOutcome({ ...base, isLong: false, leverage: 10n, margin: 100n * USDC, exitPrice: 99_00000000n });
    expect(o.profit).toBe(9_803921n);
    expect(o.loss).toBe(0n);
  });

  it('profit never exceeds margin * maxProfitMult', () => {
    const o = computeOutcome({ ...base, houseEdgeWad: 0n, isLong: true, leverage: 100n, margin: 100n * USDC, exitPrice: 120_00000000n });
    expect(o.profit).toBe(500n * USDC);
  });

  it('with k > 0 the curve is bounded by M/k', () => {
    const o = computeOutcome({ ...base, maxProfitMult: 1000n, isLong: true, leverage: 100n, margin: 100n * USDC, exitPrice: 1000_00000000n });
    expect(o.profit).toBeLessThan(500n * USDC);
  });

  it('is asymmetric in favour of the pool', () => {
    const win = computeOutcome({ ...base, isLong: true, leverage: 50n, margin: 100n * USDC, exitPrice: 100_50000000n });
    const lose = computeOutcome({ ...base, isLong: false, leverage: 50n, margin: 100n * USDC, exitPrice: 100_50000000n });
    expect(win.profit).toBeLessThan(lose.loss);
  });

  it('matches the committed vectors (shared with Foundry)', () => {
    expect(vectors.vectors.length).toBeGreaterThan(100);
    for (const v of vectors.vectors) {
      const o = computeOutcome({
        isLong: v.isLong,
        leverage: BigInt(v.leverage),
        margin: BigInt(v.margin),
        entryPrice: BigInt(v.entryPrice),
        exitPrice: BigInt(v.exitPrice),
        houseEdgeWad: BigInt(v.houseEdgeWad),
        maxProfitMult: BigInt(v.maxProfitMult),
      });
      expect(o.loss.toString()).toBe(v.loss);
      expect(o.profit.toString()).toBe(v.profit);
    }
  });
});
