import { describe, expect, it } from 'vitest';
import { RingBuffer } from '../src/ringBuffer';
import { FakeClock } from '../src/clock';
import { Aggregator } from '../src/aggregator';
import { SimulatedMarket } from '../src/feeds/simulated';
import { normalizePyth, parseHermes } from '../src/feeds/pyth';
import { canonicalJson } from '../src/auditLog';
import { loadConfig } from '../src/config';
import { PYTH_NVDA_FEED_ID } from '@ibex/shared';
import { px, rig, T_OPEN, T_WEEKEND } from './helpers';

describe('RingBuffer', () => {
  it('at() returns the newest tick at or before ts', () => {
    const r = new RingBuffer(8);
    expect(r.at(100)).toBeUndefined();
    for (const ts of [100, 200, 300]) r.push({ ts, price: BigInt(ts) });
    expect(r.at(99)).toBeUndefined();
    expect(r.at(100)?.price).toBe(100n);
    expect(r.at(299)?.price).toBe(200n);
    expect(r.at(300)?.price).toBe(300n);
    expect(r.at(1e9)?.price).toBe(300n);
    expect(r.latest()?.ts).toBe(300);
  });

  it('wraps around and forgets the oldest ticks', () => {
    const r = new RingBuffer(4);
    for (let ts = 1; ts <= 10; ts++) r.push({ ts, price: BigInt(ts) });
    expect(r.size).toBe(4);
    expect(r.at(6)).toBeUndefined();
    expect(r.at(7)?.price).toBe(7n);
    expect(r.latest()?.price).toBe(10n);
  });

  it('hasTickIn is exclusive at the start and inclusive at the end', () => {
    const r = new RingBuffer(8);
    r.push({ ts: 100, price: 1n });
    expect(r.hasTickIn(100, 350)).toBe(false);
    r.push({ ts: 350, price: 2n });
    expect(r.hasTickIn(100, 350)).toBe(true);
    expect(r.hasTickIn(100, 349)).toBe(false);
  });
});

describe('fail-closed guard', () => {
  it('is OPEN with two fresh, agreeing feeds and averages them', () => {
    const { aggregator, clock, tick } = rig();
    tick(180, 180.02);
    const ev = aggregator.evaluate(clock.now());
    expect(ev.state).toBe('OPEN');
    expect(ev.price).toBe(px(180.01));
    expect(ev.deviationBps).toBeCloseTo(1.11, 1);
  });

  it('HALTS when a feed is missing', () => {
    const { aggregator, clock } = rig();
    aggregator.onTickA({ ts: clock.now(), price: px(180) });
    const ev = aggregator.evaluate(clock.now());
    expect(ev.state).toBe('HALTED');
    expect(ev.reasons).toEqual(['FEED_B_MISSING']);
    expect(ev.price).toBeNull();
  });

  it('HALTS when the feeds deviate by more than 0.15%', () => {
    const { aggregator, clock, tick } = rig();
    tick(180, 180 * 1.0014);
    expect(aggregator.evaluate(clock.now()).state).toBe('OPEN');
    clock.advance(10);
    tick(180, 180 * 1.0016);
    const ev = aggregator.evaluate(clock.now());
    expect(ev.state).toBe('HALTED');
    expect(ev.reasons).toEqual(['DEVIATION']);
  });

  it('HALTS when a feed has been silent for more than 2000ms', () => {
    const { aggregator, clock, tick } = rig();
    tick(180);
    clock.advance(2000);
    expect(aggregator.evaluate(clock.now()).state).toBe('OPEN');
    clock.advance(1);
    aggregator.onTickA({ ts: clock.now(), price: px(180) });
    const ev = aggregator.evaluate(clock.now());
    expect(ev.state).toBe('HALTED');
    expect(ev.reasons).toEqual(['FEED_B_STALE']);
  });

  it('HALTS on a wide or missing Pyth confidence interval', () => {
    const { aggregator, clock, tick } = rig();
    tick(180, 180, 21);
    expect(aggregator.evaluate(clock.now()).reasons).toEqual(['CONFIDENCE']);
    clock.advance(1);
    aggregator.onTickB({ ts: clock.now(), price: px(180) });
    expect(aggregator.evaluate(clock.now()).reasons).toEqual(['CONFIDENCE']);
  });

  it('HALTS on non-positive prices', () => {
    const { aggregator, clock } = rig();
    aggregator.onTickA({ ts: clock.now(), price: 0n });
    aggregator.onTickB({ ts: clock.now(), price: px(180), conf: 0n });
    expect(aggregator.evaluate(clock.now()).reasons).toEqual(['BAD_PRICE']);
  });

  it('is PAUSED outside regular hours, and that can only be bypassed explicitly', () => {
    const closed = rig(T_WEEKEND);
    closed.tick(180);
    const ev = closed.aggregator.evaluate(closed.clock.now());
    expect(ev.state).toBe('PAUSED');
    expect(ev.reasons).toEqual(['MARKET_CLOSED']);
    const bypass = rig(T_WEEKEND, { ignoreMarketHours: true });
    bypass.tick(180);
    expect(bypass.aggregator.evaluate(bypass.clock.now()).state).toBe('OPEN');
  });

  it('pre-market, after-hours and holidays are PAUSED', () => {
    for (const t of [Date.UTC(2026, 11, 17, 14, 29), Date.UTC(2026, 11, 17, 21, 0), Date.UTC(2026, 11, 25, 15, 0), Date.UTC(2031, 0, 8, 15, 0)]) {
      const r = rig(t);
      r.tick(180);
      expect(r.aggregator.evaluate(t).state).toBe('PAUSED');
    }
  });

  it('circuit breaker HALTS', () => {
    const { aggregator, clock, tick } = rig();
    tick(180);
    aggregator.setCircuitBreaker(true);
    expect(aggregator.evaluate(clock.now())).toMatchObject({ state: 'HALTED', reasons: ['CIRCUIT_BREAKER'] });
  });

  it('evaluates the past from the ring buffer', () => {
    const { aggregator, clock, tick } = rig();
    tick(180);
    clock.advance(100);
    tick(181);
    expect(aggregator.evaluate(T_OPEN + 99).price).toBe(px(180));
    expect(aggregator.evaluate(T_OPEN + 100).price).toBe(px(181));
  });
});

describe('SimulatedMarket', () => {
  it('is deterministic per seed and trips the guard through its inject hooks', async () => {
    const run = async (seed: number) => {
      const clock = new FakeClock(T_OPEN);
      const agg = new Aggregator();
      const sim = new SimulatedMarket(clock, { seed });
      await agg.attach(sim.feedA, sim.feedB);
      clock.advance(1000);
      return { clock, agg, sim };
    };
    const one = await run(1), two = await run(1), three = await run(2);
    expect(one.agg.evaluate(one.clock.now()).price).toBe(two.agg.evaluate(two.clock.now()).price);
    expect(one.agg.evaluate(one.clock.now()).price).not.toBe(three.agg.evaluate(three.clock.now()).price);
    expect(one.agg.evaluate(one.clock.now()).state).toBe('OPEN');
    expect(one.agg.a.size).toBe(11);

    one.sim.inject.deviationBps = 30;
    one.clock.advance(100);
    expect(one.agg.evaluate(one.clock.now()).reasons).toEqual(['DEVIATION']);
    one.sim.inject.deviationBps = 0;
    one.sim.inject.confBps = 50;
    one.clock.advance(100);
    expect(one.agg.evaluate(one.clock.now()).reasons).toEqual(['CONFIDENCE']);
    one.sim.inject.confBps = null;
    one.clock.advance(100);
    one.sim.inject.stopB = true;
    one.clock.advance(2000);
    expect(one.agg.evaluate(one.clock.now()).state).toBe('OPEN');
    one.clock.advance(100);
    expect(one.agg.evaluate(one.clock.now()).reasons).toEqual(['FEED_B_STALE']);
  });
});

describe('Pyth Hermes parsing', () => {
  it('normalises to 8 decimals', () => {
    expect(normalizePyth('18012345', -5)).toBe(18012345000n);
    expect(normalizePyth('1801234567890', -10)).toBe(18012345678n);
    expect(normalizePyth('180', 0)).toBe(18000000000n);
  });
  it('parses a stream event and drops stale publishes', () => {
    const now = 1_800_000_000_000;
    const ev = (publish: number) => JSON.stringify({
      parsed: [{ id: PYTH_NVDA_FEED_ID.slice(2), price: { price: '18012345', conf: '2500', expo: -5, publish_time: publish } }],
    });
    expect(parseHermes(ev(now / 1000 - 1), now, PYTH_NVDA_FEED_ID, 5000)).toEqual({ ts: now, price: 18012345000n, conf: 2500000n });
    expect(parseHermes(ev(now / 1000 - 6), now, PYTH_NVDA_FEED_ID, 5000)).toBeNull();
    expect(parseHermes(JSON.stringify({ parsed: [] }), now, PYTH_NVDA_FEED_ID, 5000)).toBeNull();
  });
});

describe('config + canonical JSON', () => {
  it('canonicalJson sorts keys and stringifies bigints', () => {
    expect(canonicalJson({ b: 1n, a: { z: [2n, { y: 1, x: null }], c: undefined } })).toBe('{"a":{"c":null,"z":["2",{"x":null,"y":1}]},"b":"1"}');
  });
  it('production refuses simulated feeds, missing keys and ignored market hours', () => {
    const base = { NODE_ENV: 'production', VAULT_ADDRESS: '0x5FbDB2315678afecb367f032d93F642f64180aa3', ENGINE_SIGNER_KEY: '0x' + '11'.repeat(32), RPC_URL: 'http://x', ALPACA_KEY: 'k', ALPACA_SECRET: 's' };
    expect(() => loadConfig({ ...base }, '/nonexistent')).toThrow(/simulated/);
    expect(() => loadConfig({ ...base, FEED_A: 'alpaca', FEED_B: 'pyth', IGNORE_MARKET_HOURS: '1' }, '/nonexistent')).toThrow(/IGNORE_MARKET_HOURS/);
    expect(() => loadConfig({ ...base, FEED_A: 'alpaca', FEED_B: 'pyth', ENGINE_SIGNER_KEY: '' }, '/nonexistent')).toThrow(/ENGINE_SIGNER_KEY/);
    expect(() => loadConfig({ ...base, FEED_A: 'alpaca', FEED_B: 'pyth', VAULT_ADDRESS: '' }, '/nonexistent')).toThrow(/VAULT_ADDRESS/);
    const ok = loadConfig({ ...base, FEED_A: 'alpaca', FEED_B: 'pyth' }, '/nonexistent');
    expect(ok).toMatchObject({ feedA: 'alpaca', feedB: 'pyth', maxDeviationBps: 15, maxStalenessMs: 2000, settleDelayMs: 250, port: 8787 });
    expect(() => loadConfig({ FEED_A: 'alpaca', ALPACA_KEY: 'k', ALPACA_SECRET: 's' }, '/nonexistent')).toThrow(/both/);
  });
});
