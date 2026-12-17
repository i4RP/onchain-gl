import { priceFromNumber, SYMBOL } from '@ibex/shared';
import type { Clock } from '../clock';
import { ReconnectingWsFeed } from './reconnectingWs';

interface AlpacaMsg { T?: string; msg?: string; S?: string; bp?: number; ap?: number; p?: number; code?: number }

/**
 * Alpaca market-data stream. `feed = 'iex'` is the free tier, `'sip'` the paid consolidated tape.
 * Quotes are turned into mid prices; trades are used as-is.
 */
export class AlpacaFeed extends ReconnectingWsFeed {
  readonly name: string;
  constructor(clock: Clock, private readonly key: string, private readonly secret: string, feed: 'iex' | 'sip' = 'iex',
    baseUrl = 'wss://stream.data.alpaca.markets/v2') {
    super(clock, `${baseUrl}/${feed}`);
    this.name = `alpaca-${feed}`;
  }

  protected onMessage(raw: unknown) {
    const m = raw as AlpacaMsg;
    switch (m.T) {
      case 'success':
        if (m.msg === 'connected') this.send({ action: 'auth', key: this.key, secret: this.secret });
        else if (m.msg === 'authenticated') this.send({ action: 'subscribe', trades: [SYMBOL], quotes: [SYMBOL] });
        break;
      case 'subscription':
        this.markHealthy();
        break;
      case 'error':
        console.error(`[${this.name}] error ${m.code}: ${m.msg}`);
        break;
      case 'q':
        if (m.S === SYMBOL && m.bp && m.ap && m.bp > 0 && m.ap >= m.bp) this.emit(priceFromNumber((m.bp + m.ap) / 2));
        break;
      case 't':
        if (m.S === SYMBOL && m.p && m.p > 0) this.emit(priceFromNumber(m.p));
        break;
    }
  }
}
