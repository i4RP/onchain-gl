import type { Tick } from '@ibex/shared';

/** Fixed-size ring of ticks with non-decreasing timestamps. */
export class RingBuffer {
  private readonly buf: (Tick | undefined)[];
  private head = 0; // next write index
  private count = 0;

  constructor(readonly capacity = 4096) {
    if (capacity <= 0) throw new Error('capacity must be positive');
    this.buf = new Array(capacity);
  }

  get size() { return this.count; }

  push(t: Tick) {
    const last = this.latest();
    // Never let time go backwards inside the buffer: clamp to keep at() well defined.
    const tick = last && t.ts < last.ts ? { ...t, ts: last.ts } : t;
    this.buf[this.head] = tick;
    this.head = (this.head + 1) % this.capacity;
    if (this.count < this.capacity) this.count++;
  }

  latest(): Tick | undefined {
    if (this.count === 0) return undefined;
    return this.buf[(this.head - 1 + this.capacity) % this.capacity];
  }

  /** Newest tick with tick.ts <= ts. */
  at(ts: number): Tick | undefined {
    for (let i = 1; i <= this.count; i++) {
      const t = this.buf[(this.head - i + this.capacity * 2) % this.capacity]!;
      if (t.ts <= ts) return t;
    }
    return undefined;
  }

  /** True when a tick arrived in (afterExclusive, toInclusive]. */
  hasTickIn(afterExclusive: number, toInclusive: number): boolean {
    const t = this.at(toInclusive);
    return !!t && t.ts > afterExclusive;
  }
}
