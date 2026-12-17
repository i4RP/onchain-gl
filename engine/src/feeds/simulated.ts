import { priceFromNumber, type Tick } from '@ibex/shared';
import type { Clock } from '../clock';
import type { PriceFeedProvider } from './types';

/** Deterministic PRNG (mulberry32). */
export function mulberry32(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Standard normal via Box–Muller. */
export function gaussian(rnd: () => number): number {
  let u = 0;
  while (u === 0) u = rnd();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rnd());
}

/** Seconds in a trading year (252 days * 6.5h). */
export const TRADING_YEAR_S = 252 * 6.5 * 3600;

export interface SimOptions {
  seed?: number;
  startPrice?: number;
  /** Annualised volatility. */
  vol?: number;
  intervalMs?: number;
  /** Per-feed observation noise, bps (1 sigma). */
  noiseBps?: number;
  /** conf reported by feed B, bps of price. */
  confBps?: number;
}

/**
 * One GBM "true" price observed by two noisy feeds (A = exchange-style, B = Pyth-style with conf).
 * `inject` lets tests and local demos trigger every fail-closed path.
 */
export class SimulatedMarket {
  readonly inject = {
    /** Extra offset applied to feed A, in bps. */
    deviationBps: 0,
    stopA: false,
    stopB: false,
    /** Overrides feed B's conf (bps) when set. */
    confBps: null as number | null,
  };
  price: number;
  private readonly rnd: () => number;
  private readonly o: Required<SimOptions>;
  private sinks: { a?: (t: Tick) => void; b?: (t: Tick) => void } = {};
  private cancel: (() => void) | null = null;
  private running = 0;

  constructor(private readonly clock: Clock, opts: SimOptions = {}) {
    this.o = { seed: 42, startPrice: 180, vol: 0.45, intervalMs: 100, noiseBps: 0.3, confBps: 3, ...opts };
    this.rnd = mulberry32(this.o.seed);
    this.price = this.o.startPrice;
  }

  readonly feedA: PriceFeedProvider = {
    name: 'sim-a',
    start: (onTick) => { this.sinks.a = onTick; this.ref(); },
    stop: () => { this.sinks.a = undefined; this.unref(); },
  };
  readonly feedB: PriceFeedProvider = {
    name: 'sim-b',
    start: (onTick) => { this.sinks.b = onTick; this.ref(); },
    stop: () => { this.sinks.b = undefined; this.unref(); },
  };

  private ref() {
    if (this.running++ === 0) this.loop();
  }
  private unref() {
    if (--this.running <= 0) { this.running = 0; this.cancel?.(); this.cancel = null; }
  }

  private loop() {
    this.step();
    this.cancel = this.clock.schedule(this.o.intervalMs, () => this.loop());
  }

  /** Advance the true price by one interval and emit one tick per live feed. */
  step() {
    const dt = this.o.intervalMs / 1000 / TRADING_YEAR_S;
    const z = gaussian(this.rnd);
    this.price *= Math.exp(-0.5 * this.o.vol ** 2 * dt + this.o.vol * Math.sqrt(dt) * z);
    const ts = this.clock.now();
    const noise = () => 1 + (gaussian(this.rnd) * this.o.noiseBps) / 10_000;
    const pa = this.price * noise() * (1 + this.inject.deviationBps / 10_000);
    const pb = this.price * noise();
    if (!this.inject.stopA) this.sinks.a?.({ ts, price: priceFromNumber(pa) });
    if (!this.inject.stopB) {
      const confBps = this.inject.confBps ?? this.o.confBps;
      this.sinks.b?.({ ts, price: priceFromNumber(pb), conf: priceFromNumber((pb * confBps) / 10_000) });
    }
  }
}
