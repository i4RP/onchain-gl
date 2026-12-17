import { PRICE_DECIMALS, PYTH_NVDA_FEED_ID, type Tick } from '@ibex/shared';
import type { Clock } from '../clock';
import type { PriceFeedProvider } from './types';

/** Scale a Pyth integer `value * 10^expo` to 8 decimals. */
export function normalizePyth(value: string | bigint, expo: number): bigint {
  const v = BigInt(value);
  const shift = PRICE_DECIMALS + expo;
  return shift >= 0 ? v * 10n ** BigInt(shift) : v / 10n ** BigInt(-shift);
}

interface HermesUpdate {
  parsed?: { id: string; price: { price: string; conf: string; expo: number; publish_time: number } }[];
}

/** Parse one Hermes SSE `data:` payload into a tick, or null when unusable/too old. */
export function parseHermes(json: string, nowMs: number, feedId: string, maxPublishAgeMs: number): Tick | null {
  const u = JSON.parse(json) as HermesUpdate;
  const want = feedId.replace(/^0x/, '').toLowerCase();
  const p = u.parsed?.find((x) => x.id.replace(/^0x/, '').toLowerCase() === want);
  if (!p) return null;
  if (nowMs - p.price.publish_time * 1000 > maxPublishAgeMs) return null;
  const price = normalizePyth(p.price.price, p.price.expo);
  if (price <= 0n) return null;
  return { ts: nowMs, price, conf: normalizePyth(p.price.conf, p.price.expo) };
}

/**
 * Pyth Hermes streaming feed (Equity.US.NVDA/USD) over SSE.
 * Ticks are stamped at receive time; updates whose publish_time is too old are dropped,
 * so a frozen publisher shows up as FEED_B_STALE in the guard.
 */
export class PythHermesFeed implements PriceFeedProvider {
  readonly name = 'pyth-hermes';
  private stopped = true;
  private abort: AbortController | null = null;
  private attempt = 0;

  constructor(
    private readonly clock: Clock,
    private readonly hermesUrl = 'https://hermes.pyth.network',
    private readonly feedId: string = PYTH_NVDA_FEED_ID,
    private readonly maxPublishAgeMs = 5_000,
    private readonly stallMs = 15_000,
  ) {}

  start(onTick: (t: Tick) => void) {
    this.stopped = false;
    void this.run(onTick);
  }

  stop() {
    this.stopped = true;
    this.abort?.abort();
  }

  private async run(onTick: (t: Tick) => void) {
    const url = `${this.hermesUrl.replace(/\/$/, '')}/v2/updates/price/stream?ids[]=${this.feedId}&parsed=true&allow_unordered=false&benchmarks_only=false`;
    while (!this.stopped) {
      const abort = new AbortController();
      this.abort = abort;
      let watchdog: ReturnType<typeof setTimeout> | undefined;
      const kick = () => {
        clearTimeout(watchdog);
        watchdog = setTimeout(() => abort.abort(), this.stallMs);
      };
      try {
        kick();
        const res = await fetch(url, { headers: { accept: 'text/event-stream' }, signal: abort.signal });
        if (!res.ok || !res.body) throw new Error(`hermes HTTP ${res.status}`);
        const reader = res.body.getReader();
        const dec = new TextDecoder();
        let buf = '';
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          kick();
          buf += dec.decode(value, { stream: true });
          let nl: number;
          while ((nl = buf.indexOf('\n')) >= 0) {
            const line = buf.slice(0, nl).trimEnd();
            buf = buf.slice(nl + 1);
            if (!line.startsWith('data:')) continue;
            try {
              const tick = parseHermes(line.slice(5).trim(), this.clock.now(), this.feedId, this.maxPublishAgeMs);
              if (tick) { this.attempt = 0; onTick(tick); }
            } catch (e) {
              console.error('[pyth-hermes] bad event', (e as Error).message);
            }
          }
        }
      } catch (e) {
        if (!this.stopped) console.error('[pyth-hermes] stream error:', (e as Error).message);
      } finally {
        clearTimeout(watchdog);
      }
      if (this.stopped) return;
      const delay = Math.min(30_000, 500 * 2 ** this.attempt++);
      await new Promise((r) => setTimeout(r, delay));
    }
  }
}
