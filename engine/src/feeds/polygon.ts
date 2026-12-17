import { priceFromNumber, SYMBOL } from '@ibex/shared';
import type { Clock } from '../clock';
import { ReconnectingWsFeed } from './reconnectingWs';

interface PolygonMsg { ev?: string; status?: string; message?: string; sym?: string; bp?: number; ap?: number; p?: number }

/** Polygon.io stocks stream (same interface as AlpacaFeed, selected with FEED_A=polygon). */
export class PolygonFeed extends ReconnectingWsFeed {
  readonly name = 'polygon';
  constructor(clock: Clock, private readonly key: string, url = 'wss://socket.polygon.io/stocks') {
    super(clock, url);
  }

  protected onMessage(raw: unknown) {
    const m = raw as PolygonMsg;
    if (m.ev === 'status') {
      if (m.status === 'connected') this.send({ action: 'auth', params: this.key });
      else if (m.status === 'auth_success') this.send({ action: 'subscribe', params: `T.${SYMBOL},Q.${SYMBOL}` });
      else if (m.status === 'success') this.markHealthy();
      else console.error(`[polygon] ${m.status}: ${m.message}`);
    } else if (m.ev === 'Q' && m.sym === SYMBOL) {
      if (m.bp && m.ap && m.bp > 0 && m.ap >= m.bp) this.emit(priceFromNumber((m.bp + m.ap) / 2));
    } else if (m.ev === 'T' && m.sym === SYMBOL) {
      if (m.p && m.p > 0) this.emit(priceFromNumber(m.p));
    }
  }
}
