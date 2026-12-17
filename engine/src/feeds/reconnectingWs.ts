import type { Tick } from '@ibex/shared';
import type { Clock } from '../clock';
import type { PriceFeedProvider } from './types';

/**
 * Base for JSON WebSocket feeds: reconnects with exponential backoff and
 * leaves staleness detection to the guard (a silent socket => FEED_STALE => HALTED).
 * Uses the WebSocket global (Node >= 22).
 */
export abstract class ReconnectingWsFeed implements PriceFeedProvider {
  abstract readonly name: string;
  protected ws: WebSocket | null = null;
  private onTick: ((t: Tick) => void) | null = null;
  private stopped = true;
  private attempt = 0;
  private retry: ReturnType<typeof setTimeout> | null = null;

  constructor(protected readonly clock: Clock, private readonly url: string) {}

  /** Handle one decoded message; call `emit` for prices. */
  protected abstract onMessage(msg: unknown): void;

  protected send(obj: unknown) {
    if (this.ws?.readyState === WebSocket.OPEN) this.ws.send(JSON.stringify(obj));
  }

  protected emit(price: bigint) {
    if (price > 0n) this.onTick?.({ ts: this.clock.now(), price });
  }

  /** Call once the venue confirms the subscription; resets the backoff. */
  protected markHealthy() { this.attempt = 0; }

  start(onTick: (t: Tick) => void) {
    this.onTick = onTick;
    this.stopped = false;
    this.connect();
  }

  stop() {
    this.stopped = true;
    if (this.retry) clearTimeout(this.retry);
    this.ws?.close();
    this.ws = null;
  }

  private connect() {
    if (this.stopped) return;
    const ws = new WebSocket(this.url);
    this.ws = ws;
    ws.onmessage = (ev) => {
      try {
        const data = JSON.parse(String(ev.data)) as unknown;
        for (const m of Array.isArray(data) ? data : [data]) this.onMessage(m);
      } catch (e) {
        console.error(`[${this.name}] bad message`, (e as Error).message);
      }
    };
    ws.onerror = () => { /* close follows */ };
    ws.onclose = () => {
      if (this.ws !== ws || this.stopped) return;
      const delay = Math.min(30_000, 500 * 2 ** this.attempt++);
      console.error(`[${this.name}] disconnected, retry in ${delay}ms`);
      this.retry = setTimeout(() => this.connect(), delay);
    };
  }
}
