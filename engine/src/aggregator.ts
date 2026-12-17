import { DEFAULT_GUARD, type Tick } from '@ibex/shared';
import { evaluateGuard, type Evaluation, type GuardOptions } from './guard';
import { RingBuffer } from './ringBuffer';
import type { PriceFeedProvider } from './feeds/types';
import type { Clock } from './clock';

export const DEFAULT_GUARD_OPTIONS: GuardOptions = {
  ...DEFAULT_GUARD,
  ignoreMarketHours: false,
  requireConf: true,
};

/** Holds the two timestamped tick histories and answers "what was the state at time t". */
export class Aggregator {
  readonly a: RingBuffer;
  readonly b: RingBuffer;
  private breaker = false;
  readonly opts: GuardOptions;

  constructor(opts: Partial<GuardOptions> = {}, capacity = 4096) {
    this.opts = { ...DEFAULT_GUARD_OPTIONS, ...opts };
    this.a = new RingBuffer(capacity);
    this.b = new RingBuffer(capacity);
  }

  onTickA = (t: Tick) => this.a.push(t);
  onTickB = (t: Tick) => this.b.push(t);

  /** Manual kill switch. While set, nothing is accepted or signed. */
  setCircuitBreaker(on: boolean) { this.breaker = on; }
  get circuitBreaker() { return this.breaker; }

  evaluate(t: number): Evaluation {
    try {
      return evaluateGuard(t, this.a.at(t), this.b.at(t), this.breaker, this.opts);
    } catch {
      return { state: 'HALTED', reasons: ['BAD_PRICE'], price: null, a: null, b: null, deviationBps: null, confBps: null };
    }
  }

  async attach(feedA: PriceFeedProvider, feedB: PriceFeedProvider) {
    await feedA.start(this.onTickA);
    await feedB.start(this.onTickB);
  }
}

/** Convenience for callers that only need "now". */
export function evaluateNow(agg: Aggregator, clock: Clock): Evaluation {
  return agg.evaluate(clock.now());
}
