/** Time source + scheduler. Everything time-dependent goes through this so tests are deterministic. */
export interface Clock {
  /** Unix ms. */
  now(): number;
  /** Run `fn` after `ms`. Returns a cancel function. */
  schedule(ms: number, fn: () => void): () => void;
}

export class SystemClock implements Clock {
  now() { return Date.now(); }
  schedule(ms: number, fn: () => void) {
    const h = setTimeout(fn, ms);
    return () => clearTimeout(h);
  }
}

interface Timer { at: number; seq: number; fn: () => void }

/** Manually advanced clock for tests. Timers fire in (time, insertion) order. */
export class FakeClock implements Clock {
  private t: number;
  private seq = 0;
  private timers: Timer[] = [];
  constructor(startMs: number) { this.t = startMs; }
  now() { return this.t; }
  schedule(ms: number, fn: () => void) {
    const timer: Timer = { at: this.t + Math.max(0, ms), seq: this.seq++, fn };
    this.timers.push(timer);
    return () => { this.timers = this.timers.filter((x) => x !== timer); };
  }
  /** Advance time, firing due timers synchronously. */
  advance(ms: number) {
    const end = this.t + ms;
    for (;;) {
      const next = this.timers
        .filter((x) => x.at <= end)
        .sort((x, y) => x.at - y.at || x.seq - y.seq)[0];
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = next.at;
      next.fn();
    }
    this.t = end;
  }
  /** Advance in 1ms steps, yielding to the event loop so awaited code can progress. */
  async advanceAsync(ms: number) {
    for (let i = 0; i < ms; i++) {
      this.advance(1);
      await flush();
    }
  }
}

/** Let pending promise continuations run. */
export function flush(): Promise<void> {
  return new Promise((r) => setImmediate(r));
}
