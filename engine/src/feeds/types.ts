import type { Tick } from '@ibex/shared';

/** A swappable price source. Implementations stamp ticks with the engine clock (receive time). */
export interface PriceFeedProvider {
  readonly name: string;
  start(onTick: (t: Tick) => void): Promise<void> | void;
  stop(): void;
}
