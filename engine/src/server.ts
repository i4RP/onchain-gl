import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import { marketStatus, type EngineStatus, type OrderRequest } from '@ibex/shared';
import type { Aggregator } from './aggregator';
import type { Clock } from './clock';
import type { SettlementEngine } from './settlement';

export interface ServerOptions {
  clock: Clock;
  aggregator: Aggregator;
  engine: SettlementEngine;
  chainId: number;
  vault: string;
  corsOrigin?: string;
  trustProxy?: boolean;
  /** Max POST /order per IP per window. */
  orderLimit?: number;
  windowMs?: number;
  maxBodyBytes?: number;
  maxStreamsPerIp?: number;
  statusIntervalMs?: number;
  priceIntervalMs?: number;
}

export function buildStatus(o: Pick<ServerOptions, 'clock' | 'aggregator' | 'engine' | 'chainId' | 'vault'>): EngineStatus {
  const ts = o.clock.now();
  const ev = o.aggregator.evaluate(ts);
  return {
    state: ev.state,
    reasons: ev.reasons,
    ts,
    symbol: 'NVDA',
    price: ev.price?.toString() ?? null,
    feedA: ev.a?.price.toString() ?? null,
    feedB: ev.b?.price.toString() ?? null,
    deviationBps: ev.deviationBps,
    confBps: ev.confBps,
    marketOpen: o.aggregator.opts.ignoreMarketHours || marketStatus(ts).open,
    chainId: o.chainId,
    vault: o.vault,
    signer: o.engine.signerAddress,
  };
}

export function createEngineServer(opts: ServerOptions): Server & { shutdown(): void } {
  const o = {
    corsOrigin: '*', trustProxy: false, orderLimit: 30, windowMs: 10_000, maxBodyBytes: 4096,
    maxStreamsPerIp: 8, statusIntervalMs: 250, priceIntervalMs: 100, ...opts,
  };
  const hits = new Map<string, { n: number; reset: number }>();
  const streams = new Map<string, number>();
  const clients = new Set<ServerResponse>();

  const ipOf = (req: IncomingMessage) => {
    if (o.trustProxy) {
      const h = req.headers['fly-client-ip'] ?? req.headers['x-forwarded-for'];
      const v = Array.isArray(h) ? h[0] : h;
      if (v) return v.split(',')[0]!.trim();
    }
    return req.socket.remoteAddress ?? 'unknown';
  };
  const limited = (ip: string) => {
    const now = Date.now();
    if (hits.size > 50_000) for (const [k, v] of hits) if (v.reset < now) hits.delete(k);
    const h = hits.get(ip);
    if (!h || h.reset < now) { hits.set(ip, { n: 1, reset: now + o.windowMs }); return false; }
    return ++h.n > o.orderLimit;
  };
  const cors = { 'access-control-allow-origin': o.corsOrigin, 'access-control-allow-headers': 'content-type', 'access-control-allow-methods': 'GET,POST,OPTIONS', vary: 'origin' };
  const json = (res: ServerResponse, code: number, body: unknown) => {
    res.writeHead(code, { ...cors, 'content-type': 'application/json', 'cache-control': 'no-store' });
    res.end(JSON.stringify(body));
  };

  const readBody = (req: IncomingMessage) =>
    new Promise<string>((resolve, reject) => {
      let size = 0;
      const chunks: Buffer[] = [];
      req.on('data', (c: Buffer) => {
        size += c.length;
        if (size > o.maxBodyBytes) { chunks.length = 0; reject(new Error('too large')); return; }
        chunks.push(c);
      });
      req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
      req.on('error', reject);
    });

  const server = createServer((req, res) => {
    const path = (req.url ?? '/').split('?')[0];
    if (req.method === 'OPTIONS') { res.writeHead(204, cors); res.end(); return; }

    if (req.method === 'GET' && path === '/health') return json(res, 200, { ok: true });
    if (req.method === 'GET' && path === '/status') return json(res, 200, buildStatus(o));

    if (req.method === 'GET' && path === '/stream') {
      const ip = ipOf(req);
      const n = streams.get(ip) ?? 0;
      if (n >= o.maxStreamsPerIp) return json(res, 429, { ok: false, error: 'too many streams' });
      streams.set(ip, n + 1);
      res.writeHead(200, { ...cors, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive', 'x-accel-buffering': 'no' });
      res.write(`retry: 1000\n\nevent: status\ndata: ${JSON.stringify(buildStatus(o))}\n\n`);
      clients.add(res);
      req.on('close', () => {
        clients.delete(res);
        const left = (streams.get(ip) ?? 1) - 1;
        if (left <= 0) streams.delete(ip); else streams.set(ip, left);
      });
      return;
    }

    if (req.method === 'POST' && path === '/order') {
      if (limited(ipOf(req))) return json(res, 429, { ok: false, error: 'rate limited' });
      readBody(req)
        .then(async (body) => {
          let parsed: OrderRequest;
          try { parsed = JSON.parse(body) as OrderRequest; } catch { return json(res, 400, { ok: false, error: 'invalid JSON' }); }
          const out = await o.engine.submit(parsed);
          // Business rejections are 200 with ok:false so the client always gets state/reasons.
          json(res, 200, out);
        })
        .catch(() => {
          // Answer first, then drop the connection so an oversized upload cannot keep streaming.
          res.once('finish', () => req.destroy());
          if (!res.headersSent) json(res, 413, { ok: false, error: 'body too large' });
        });
      return;
    }
    json(res, 404, { ok: false, error: 'not found' });
  });

  const broadcast = (event: string, data: unknown) => {
    if (clients.size === 0) return;
    const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
    for (const c of clients) c.write(msg);
  };
  const statusTimer = setInterval(() => {
    o.engine.observe();
    broadcast('status', buildStatus(o));
  }, o.statusIntervalMs);
  const priceTimer = setInterval(() => {
    if (clients.size === 0) return;
    const ts = o.clock.now();
    const ev = o.aggregator.evaluate(ts);
    // Indicative price for the chart; null while a feed is unusable.
    broadcast('price', { ts, price: ev.price?.toString() ?? null });
  }, o.priceIntervalMs);

  return Object.assign(server, {
    shutdown() {
      clearInterval(statusTimer);
      clearInterval(priceTimer);
      for (const c of clients) c.end();
      server.close();
    },
  });
}
