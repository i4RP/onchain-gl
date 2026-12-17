import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import type { EngineStatus, OrderResponse } from '@ibex/shared';
import { Aggregator } from '../src/aggregator';
import { AuditLog, MemorySink } from '../src/auditLog';
import { SystemClock } from '../src/clock';
import { SimulatedMarket } from '../src/feeds/simulated';
import { createEngineServer } from '../src/server';
import { SettlementEngine } from '../src/settlement';
import { LocalKeySigner } from '../src/signer';
import { CHAIN_ID, ENGINE_KEY, request, VAULT } from './helpers';

describe('HTTP API', () => {
  const clock = new SystemClock();
  const aggregator = new Aggregator({ ignoreMarketHours: true });
  const sim = new SimulatedMarket(clock, { seed: 3, intervalMs: 20 });
  const sink = new MemorySink();
  const engine = new SettlementEngine({ clock, aggregator, signer: new LocalKeySigner(ENGINE_KEY), audit: new AuditLog(sink), chainId: CHAIN_ID, vault: VAULT });
  const server = createEngineServer({ clock, aggregator, engine, chainId: CHAIN_ID, vault: VAULT, orderLimit: 4, statusIntervalMs: 50, priceIntervalMs: 20 });
  let base = '';

  beforeAll(async () => {
    await aggregator.attach(sim.feedA, sim.feedB);
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    await new Promise((r) => setTimeout(r, 60));
  });
  afterAll(() => { sim.feedA.stop(); sim.feedB.stop(); server.shutdown(); });

  it('GET /health and /status', async () => {
    expect(await (await fetch(`${base}/health`)).json()).toEqual({ ok: true });
    const res = await fetch(`${base}/status`);
    expect(res.headers.get('access-control-allow-origin')).toBe('*');
    const s = (await res.json()) as EngineStatus;
    expect(s).toMatchObject({ state: 'OPEN', reasons: [], symbol: 'NVDA', marketOpen: true, chainId: CHAIN_ID, vault: VAULT, signer: engine.signerAddress });
    expect(Number(s.price)).toBeGreaterThan(100e8);
    expect((await fetch(`${base}/nope`)).status).toBe(404);
    expect((await fetch(`${base}/order`, { method: 'OPTIONS' })).status).toBe(204);
  });

  it('GET /stream emits status and price events', async () => {
    const ctl = new AbortController();
    const res = await fetch(`${base}/stream`, { signal: ctl.signal });
    expect(res.headers.get('content-type')).toBe('text/event-stream');
    const reader = res.body!.getReader();
    let text = '';
    while (!(text.includes('event: price') && text.includes('event: status'))) {
      const { value, done } = await reader.read();
      if (done) break;
      text += new TextDecoder().decode(value);
    }
    ctl.abort();
    const price = /event: price\ndata: (.+)\n/.exec(text)![1]!;
    expect(JSON.parse(price)).toMatchObject({ ts: expect.any(Number), price: expect.stringMatching(/^\d+$/) });
    const status = /event: status\ndata: (.+)\n/.exec(text)![1]!;
    expect(JSON.parse(status).state).toBe('OPEN');
  });

  it('POST /order settles after ~250ms, then rate limits', async () => {
    const post = (body: unknown) => fetch(`${base}/order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });
    const { req } = await request(Date.now());
    const t0 = Date.now();
    const out = (await (await post(req)).json()) as OrderResponse;
    expect(Date.now() - t0).toBeGreaterThanOrEqual(245);
    expect(out.ok).toBe(true);
    if (out.ok) {
      expect(out.settleTime - out.orderTime).toBe(250);
      expect(out.engineSignature).toMatch(/^0x[0-9a-f]{130}$/);
    }
    expect(sink.records().some((x) => x.type === 'settlement')).toBe(true);

    expect((await post('{not json')).status).toBe(400);
    expect((await post({ order: { user: 'x' }, signature: '0x' + 'ab'.repeat(5000) })).status).toBe(413);
    expect(await (await post(req)).json()).toEqual({ ok: false, error: 'duplicate order' });
    expect((await post(req)).status).toBe(429);
  });
});
