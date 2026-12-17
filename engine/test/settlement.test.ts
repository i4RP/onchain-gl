import { describe, expect, it } from 'vitest';
import { hashOrder, hashSettlement, SETTLEMENT_TYPES, vaultDomain, type OrderResponse, type Settlement } from '@ibex/shared';
import { recoverAddress, verifyTypedData, type Address, type Hex } from 'viem';
import { flush } from '../src/clock';
import type { AccountState, ChainReader, Relayer } from '../src/chain';
import { alice, CHAIN_ID, mallory, px, request, rig, signOrder, toRequest, makeOrder, T_OPEN, T_WEEKEND, VAULT } from './helpers';

type Ok = Extract<OrderResponse, { ok: true }>;
type Err = Extract<OrderResponse, { ok: false }>;

/** Runs one order through a clean 250ms window: 180 at t_order, `exit` from +100ms on. */
async function roundTrip(r: ReturnType<typeof rig>, exit = 180.09, over = {}) {
  r.tick(180);
  const { order, req } = await request(r.clock.now(), over);
  const p = r.engine.submit(req);
  await flush();
  r.clock.advance(100);
  r.tick(exit);
  r.clock.advance(150);
  return { order, req, res: await p };
}

describe('250ms delayed settlement', () => {
  it('uses the price at t_order and the price at exactly t_order + 250ms', async () => {
    const r = rig();
    r.tick(180);
    r.clock.advance(40); // order arrives 40ms after the last tick
    const tOrder = r.clock.now();
    const { order, req } = await request(tOrder);
    let done = false;
    const p = r.engine.submit(req).then((x) => { done = true; return x; });
    await flush();

    r.clock.advance(1);
    r.tick(999 / 5.5); // after t_order: must not affect P0
    r.clock.advance(99);
    r.tick(180.5);
    r.clock.advance(149); // t_order + 249ms
    r.tick(180.9); // last tick inside the window
    await flush();
    expect(done).toBe(false); // still unsettled at 249ms
    expect(r.sink.lines).toHaveLength(0);

    r.clock.advance(1); // t_order + 250ms -> timer fires
    r.clock.advance(1);
    r.tick(190); // after t_settle: must not affect P1
    const res = (await p) as Ok;

    expect(res.ok).toBe(true);
    expect(res.orderTime).toBe(tOrder);
    expect(res.settleTime).toBe(tOrder + 250);
    expect(res.entryPrice).toBe(px(180).toString());
    expect(res.exitPrice).toBe(px(180.9).toString());
    expect(res.orderHash).toBe(hashOrder(CHAIN_ID, VAULT, order));
    // long 100x, +0.5% => raw 0.5 => 100 * 0.5 / (1 + 0.2 * 0.5) = 45.454545
    expect(res.win).toBe(true);
    expect(res.profit).toBe('45454545');
    expect(res.loss).toBe('0');
  });

  it('computes losses with the shared curve', async () => {
    const r = rig();
    const { res } = await roundTrip(r, 179.91, { isLong: true, leverage: 100, margin: 100_000_000n });
    expect(res).toMatchObject({ ok: true, win: false, profit: '0', loss: '5000000' });
  });

  it('signs a Settlement that verifies against the shared EIP-712 definitions', async () => {
    const r = rig();
    const { res } = await roundTrip(r);
    const ok = res as Ok;
    const s: Settlement = {
      orderHash: ok.orderHash, entryPrice: BigInt(ok.entryPrice), exitPrice: BigInt(ok.exitPrice),
      orderTime: BigInt(ok.orderTime), settleTime: BigInt(ok.settleTime),
    };
    expect(await verifyTypedData({
      address: r.signer.address, domain: vaultDomain(CHAIN_ID, VAULT), types: SETTLEMENT_TYPES, primaryType: 'Settlement', message: s, signature: ok.engineSignature,
    })).toBe(true);
    expect(await recoverAddress({ hash: hashSettlement(CHAIN_ID, VAULT, s), signature: ok.engineSignature })).toBe(r.signer.address);
    // any altered field breaks it
    expect(await recoverAddress({ hash: hashSettlement(CHAIN_ID, VAULT, { ...s, exitPrice: s.exitPrice + 1n }), signature: ok.engineSignature })).not.toBe(r.signer.address);
  });
});

describe('fail-closed: no signature is ever produced', () => {
  const noSignature = (r: ReturnType<typeof rig>) => expect(r.sink.records().filter((x) => x.type === 'settlement')).toHaveLength(0);

  it('rejects at intake when HALTED (deviation / stale / confidence / breaker / no data)', async () => {
    const cases: [string, (r: ReturnType<typeof rig>) => void, string][] = [
      ['deviation', (r) => r.tick(180, 180.4), 'DEVIATION'],
      ['stale', (r) => { r.tick(180); r.clock.advance(2001); }, 'FEED_A_STALE'],
      ['conf', (r) => r.tick(180, 180, 40), 'CONFIDENCE'],
      ['breaker', (r) => { r.tick(180); r.aggregator.setCircuitBreaker(true); }, 'CIRCUIT_BREAKER'],
      ['nodata', () => undefined, 'FEED_A_MISSING'],
    ];
    for (const [, setup, reason] of cases) {
      const r = rig();
      setup(r);
      const { req } = await request(r.clock.now());
      const res = (await r.engine.submit(req)) as Err;
      expect(res.ok).toBe(false);
      expect(res.state).toBe('HALTED');
      expect(res.reasons).toContain(reason);
      noSignature(r);
    }
  });

  it('rejects at intake when the market is closed (PAUSED)', async () => {
    const r = rig(T_WEEKEND);
    r.tick(180);
    const { req } = await request(r.clock.now());
    const res = (await r.engine.submit(req)) as Err;
    expect(res).toMatchObject({ ok: false, state: 'PAUSED', reasons: ['MARKET_CLOSED'] });
    noSignature(r);
  });

  it('voids an accepted order when the feeds diverge during the 250ms window', async () => {
    const r = rig();
    r.tick(180);
    const { req } = await request(r.clock.now());
    const p = r.engine.submit(req);
    await flush();
    r.clock.advance(100);
    r.tick(180, 181); // 0.55% apart
    r.clock.advance(150);
    const res = (await p) as Err;
    expect(res).toMatchObject({ ok: false, state: 'HALTED', reasons: ['DEVIATION'] });
    noSignature(r);
    expect(r.sink.records().map((x) => x.type)).toEqual(['void']);
    // the voided hash can never be replayed
    expect(await r.engine.submit(req)).toMatchObject({ ok: false });
  });

  it('voids when a feed delivers no new tick inside the window', async () => {
    const r = rig();
    r.tick(180);
    const { req } = await request(r.clock.now());
    const p = r.engine.submit(req);
    await flush();
    r.clock.advance(100);
    r.aggregator.onTickA({ ts: r.clock.now(), price: px(180.1) }); // only feed A moves
    r.clock.advance(150);
    const res = (await p) as Err;
    expect(res).toMatchObject({ ok: false, state: 'HALTED', reasons: ['FEED_B_STALE'] });
    noSignature(r);
  });

  it('voids when the breaker is pulled or the session closes mid-flight', async () => {
    const r = rig();
    r.tick(180);
    const { req } = await request(r.clock.now());
    const p = r.engine.submit(req);
    await flush();
    r.clock.advance(100);
    r.tick(180.1);
    r.aggregator.setCircuitBreaker(true);
    r.clock.advance(150);
    expect(await p).toMatchObject({ ok: false, reasons: ['CIRCUIT_BREAKER'] });

    const close = Date.UTC(2026, 11, 17, 21, 0, 0); // 16:00 ET
    const c = rig(close - 100);
    c.tick(180);
    const o = await request(c.clock.now());
    const pc = c.engine.submit(o.req);
    await flush();
    c.clock.advance(90);
    c.tick(180.1);
    c.clock.advance(160);
    expect(await pc).toMatchObject({ ok: false, state: 'PAUSED', reasons: ['MARKET_CLOSED'] });
    noSignature(c);
  });

  it('does not sign when the audit log cannot be written', async () => {
    const r = rig();
    r.sink.write = () => { throw new Error('disk full'); };
    const { res } = await roundTrip(r);
    expect(res).toMatchObject({ ok: false, error: 'internal error' });
  });
});

describe('order authorisation', () => {
  it('rejects tampered orders, foreign signatures and malformed input', async () => {
    const r = rig();
    r.tick(180);
    const now = r.clock.now();
    const order = makeOrder(now);
    const sig = await signOrder(order);
    expect(await r.engine.submit(toRequest({ ...order, margin: order.margin * 2n }, sig))).toEqual({ ok: false, error: 'invalid signature' });
    expect(await r.engine.submit(toRequest({ ...order, isLong: false }, sig))).toEqual({ ok: false, error: 'invalid signature' });
    expect(await r.engine.submit(toRequest(order, await signOrder(order, mallory)))).toEqual({ ok: false, error: 'invalid signature' });
    expect(await r.engine.submit(toRequest(order, '0x1234'))).toEqual({ ok: false, error: 'invalid signature' });

    const bad = async (over: object) => (await r.engine.submit({ ...toRequest(order, sig), order: { ...toRequest(order, sig).order, ...over } })).ok;
    expect(await bad({ leverage: 3 })).toBe(false);
    expect(await bad({ leverage: 1000 })).toBe(false);
    expect(await bad({ margin: '0' })).toBe(false);
    expect(await bad({ margin: '-5' })).toBe(false);
    expect(await bad({ margin: '1e9' })).toBe(false);
    expect(await bad({ user: '0x123' })).toBe(false);
    expect(await bad({ deadline: String(Math.floor(now / 1000) + 2) })).toBe(false);
    expect(await bad({ deadline: String(Math.floor(now / 1000) + 86400) })).toBe(false);
    expect(await r.engine.submit({} as never)).toMatchObject({ ok: false });
    expect(await r.engine.submit(null as never)).toMatchObject({ ok: false });
    expect(r.sink.lines).toHaveLength(0);
  });

  it('rejects replays and a second in-flight order from the same user', async () => {
    const r = rig();
    r.tick(180);
    const first = await request(r.clock.now());
    const second = await request(r.clock.now());
    const p1 = r.engine.submit(first.req);
    const p2 = r.engine.submit(second.req);
    expect(await p2).toEqual({ ok: false, error: 'order already in flight' });
    await flush();
    r.clock.advance(100);
    r.tick(180.2);
    r.clock.advance(150);
    expect((await p1).ok).toBe(true);
    // replay of the settled order
    expect(await r.engine.submit(first.req)).toEqual({ ok: false, error: 'duplicate order' });
    // the user is free again; the previously refused order was never consumed
    const p3 = r.engine.submit(second.req);
    await flush();
    r.clock.advance(100);
    r.tick(180.3);
    r.clock.advance(150);
    expect((await p3).ok).toBe(true);
    expect(r.sink.records().filter((x) => x.type === 'settlement')).toHaveLength(2);
  });
});

describe('chain pre-checks and relay', () => {
  const state: AccountState = {
    paused: false, marginCap: 250_000_000n, claimable: 100_000_000n, pendingWithdrawal: 0n, queued: 0n,
    totalQueued: 0n, maxQueuedLiability: 10_000_000_000n, orderUsed: false,
  };
  const chainWith = (over: Partial<AccountState> = {}, sessionKeys: Record<string, bigint> = {}): ChainReader => ({
    accountState: async () => ({ ...state, ...over }),
    sessionKeyExpiry: async (_u: Address, key: Address) => sessionKeys[key] ?? 0n,
    verifyOrderSignature: async () => false,
    riskParams: async () => ({ houseEdgeWad: 0n, maxProfitMult: 3n, maxLeverage: 50 }),
  });

  it('refuses orders the vault would reject', async () => {
    const cases: [Partial<AccountState>, object, string][] = [
      [{ paused: true }, {}, 'vault paused'],
      [{ orderUsed: true }, {}, 'order already settled'],
      [{ marginCap: 25_000_000n }, {}, 'margin above cap'],
      [{ claimable: 99_999_999n }, {}, 'insufficient balance'],
      [{ totalQueued: 10_000_000_001n }, {}, 'payout queue full'],
      [{ queued: 5n }, { useQueue: true }, 'insufficient queue balance'],
    ];
    for (const [over, orderOver, error] of cases) {
      const r = rig(T_OPEN, {}, { chain: chainWith(over) });
      const { res } = await roundTrip(r, 180.09, orderOver);
      expect(res).toEqual({ ok: false, error });
      expect(r.sink.lines).toHaveLength(0);
    }
    // funds already in a pending withdrawal do NOT back a new stake (they could leave before settlement)
    expect((await roundTrip(rig(T_OPEN, {}, { chain: chainWith({ claimable: 0n, pendingWithdrawal: 100_000_000n }) }))).res).toMatchObject({ ok: false, error: 'insufficient balance' });
    // queue stake works with enough queue
    expect((await roundTrip(rig(T_OPEN, {}, { chain: chainWith({ claimable: 0n, queued: 100_000_000n }) }), 180.09, { useQueue: true })).res.ok).toBe(true);
  });

  it('accepts an unexpired session key and rejects an expired or unknown one', async () => {
    const nowS = BigInt(Math.floor(T_OPEN / 1000));
    const run = async (keys: Record<string, bigint>) => {
      const r = rig(T_OPEN, {}, { chain: chainWith({}, keys) });
      r.tick(180);
      const order = makeOrder(r.clock.now());
      const p = r.engine.submit(toRequest(order, await signOrder(order, mallory)));
      await flush();
      r.clock.advance(100);
      r.tick(180.1);
      r.clock.advance(150);
      return p;
    };
    expect((await run({ [mallory.address]: nowS + 3600n })).ok).toBe(true);
    expect(await run({ [mallory.address]: nowS - 1n })).toEqual({ ok: false, error: 'invalid signature' });
    expect(await run({})).toEqual({ ok: false, error: 'invalid signature' });
  });

  it('uses on-chain risk params and relays; a relay failure still returns the signature', async () => {
    const sent: unknown[][] = [];
    const relayer: Relayer = { settle: async (...a) => { sent.push(a); return '0xabc' as Hex; } };
    const r = rig(T_OPEN, {}, { chain: chainWith(), relayer });
    await r.engine.refreshRisk();
    r.tick(180);
    expect(await r.engine.submit((await request(r.clock.now(), { leverage: 100 })).req)).toEqual({ ok: false, error: 'leverage above max' });
    const { res, order } = await roundTrip(r, 181.8, { leverage: 50 });
    // long 50x +1% => raw 0.5, k = 0 => profit 50
    expect(res).toMatchObject({ ok: true, profit: '50000000', txHash: '0xabc' });
    expect(sent).toHaveLength(1);
    expect(sent[0]![0]).toEqual(order);
    expect(r.sink.records().map((x) => x.type)).toEqual(['settlement', 'relay']);

    const failing = rig(T_OPEN, {}, { relayer: { settle: async () => { throw new Error('rpc down'); } } });
    const out = (await roundTrip(failing)).res as Ok;
    expect(out.ok).toBe(true);
    expect(out.txHash).toBeUndefined();
    expect(out.engineSignature).toMatch(/^0x[0-9a-f]{130}$/);
  });
});

describe('audit log', () => {
  it('is deterministic: identical inputs produce byte-identical lines', async () => {
    const run = async () => {
      const r = rig();
      r.engine.observe();
      r.tick(180);
      r.engine.observe();
      const order = makeOrder(r.clock.now(), { nonce: 7n });
      const p = r.engine.submit(toRequest(order, await signOrder(order)));
      await flush();
      r.clock.advance(100);
      r.tick(180.2, 180.21);
      r.clock.advance(150);
      await p;
      r.clock.advance(3000);
      r.engine.observe();
      return r.sink.lines;
    };
    const a = await run();
    const b = await run();
    expect(a).toEqual(b);
    expect(a).toHaveLength(4);
    const recs = a.map((l) => JSON.parse(l));
    expect(recs.map((x) => x.type)).toEqual(['state', 'state', 'settlement', 'state']);
    expect(recs.map((x) => x.state ?? null)).toEqual(['HALTED', 'OPEN', null, 'HALTED']);
    const s = recs[2];
    expect(Object.keys(s)).toEqual([...Object.keys(s)].sort());
    expect(s.ts).toBe(T_OPEN + 250);
    expect(s.guardOrder.a).toEqual({ conf: null, price: px(180).toString(), ts: T_OPEN });
    expect(s.guardSettle.b.price).toBe(px(180.21).toString());
    expect(s.settlement.exitPrice).toBe(((px(180.2) + px(180.21)) / 2n).toString());
    expect(s.order.user).toBe(alice.address);
    expect(s.engineSignature).toMatch(/^0x/);
    expect(s.outcome.win).toBe(true);
  });
});
