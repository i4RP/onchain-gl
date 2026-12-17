import { describe, expect, it } from 'vitest';
import { DEFAULT_RISK, USDC, VaultModel } from '../src';

const P = 100_00000000n;
const up = (bps: bigint) => P + (P * bps) / 10_000n;
const cfg = { ...DEFAULT_RISK, bootstrapMarginCap: 250n * USDC };

function held(v: VaultModel, deposits: bigint) {
  let sum = v.poolBalance;
  for (const b of v.balances.values()) sum += b;
  expect(sum).toBe(deposits);
}

describe('VaultModel FIFO queue', () => {
  it('starts from zero: winners queue, losers fund the queue in order', () => {
    const v = new VaultModel(cfg);
    for (const u of ['a', 'b', 'c']) v.deposit(u, 100n * USDC);

    // a wins with an empty pool -> everything queued
    const r1 = v.settle({ user: 'a', isLong: true, leverage: 100n as never as number, margin: 100n * USDC, useQueue: false }, P, up(10n));
    expect(r1.paidNow).toBe(0n);
    expect(r1.queued).toBe(r1.profit);
    // b wins too -> behind a
    const r2 = v.settle({ user: 'b', isLong: true, leverage: 100, margin: 100n * USDC, useQueue: false }, P, up(10n));
    expect(v.pendingEntries).toBe(2);
    expect(v.aheadOf('b')).toBe(r1.profit);

    // c loses 5 USDC -> partially pays a only
    const r3 = v.settle({ user: 'c', isLong: false, leverage: 50, margin: 100n * USDC, useQueue: false }, P, up(10n));
    expect(r3.loss).toBe(5n * USDC);
    expect(v.balanceOf('a')).toBe(100n * USDC + 5n * USDC);
    expect(v.queuedOf('a')).toBe(r1.profit - 5n * USDC);
    expect(v.queuedOf('b')).toBe(r2.profit);
    expect(v.poolBalance).toBe(0n);
    expect(v.rewardOf('c')).toBe(5n * 10n ** 17n);
    held(v, 300n * USDC);
  });

  it('queue balance can be staked; losing it cancels the IOU without moving USDC', () => {
    const v = new VaultModel(cfg);
    v.deposit('a', 100n * USDC);
    const r1 = v.settle({ user: 'a', isLong: true, leverage: 100, margin: 100n * USDC, useQueue: false }, P, up(10n));
    const q = r1.queued;
    const r2 = v.settle({ user: 'a', isLong: false, leverage: 100, margin: q, useQueue: true }, P, up(50n));
    expect(r2.loss).toBe(q / 2n);
    expect(v.queuedOf('a')).toBe(q - r2.loss);
    expect(v.totalQueued).toBe(q - r2.loss);
    expect(v.poolBalance).toBe(0n);
    // funding the pool pays only the net amount
    v.fundPool(1_000n * USDC);
    expect(v.queuedOf('a')).toBe(0n);
    expect(v.balanceOf('a')).toBe(100n * USDC + q - r2.loss);
    expect(v.pendingEntries).toBe(0);
  });

  it('enforces the pool-ratio margin cap', () => {
    const v = new VaultModel(DEFAULT_RISK);
    v.deposit('a', 1_000n * USDC);
    expect(v.marginCap()).toBe(25n * USDC);
    expect(() => v.settle({ user: 'a', isLong: true, leverage: 1, margin: 26n * USDC, useQueue: false }, P, P)).toThrow('MarginTooLarge');
    v.fundPool(10_000n * USDC);
    expect(v.marginCap()).toBe(250n * USDC);
  });
});
