import {
  computeOutcome, DEFAULT_RISK, hashOrder, LEVERAGES, ORDER_TYPES, SETTLE_DELAY_MS, vaultDomain,
  type HaltReason, type Order, type OrderRequest, type OrderResponse, type Settlement, type Tick,
} from '@ibex/shared';
import { isAddress, isHex, getAddress, recoverTypedDataAddress, type Address, type Hex } from 'viem';
import type { Aggregator } from './aggregator';
import type { AuditLog } from './auditLog';
import type { ChainReader, Relayer, RiskParams } from './chain';
import type { Clock } from './clock';
import type { Evaluation } from './guard';
import type { Signer } from './signer';

/** Which feeds must have produced a new tick inside (t_order, t_settle]. */
export type FreshTickMode = 'both' | 'any' | 'none';

export interface SettlementEngineOptions {
  clock: Clock;
  aggregator: Aggregator;
  signer: Signer;
  audit: AuditLog;
  chainId: number;
  vault: Address;
  chain?: ChainReader;
  relayer?: Relayer;
  settleDelayMs?: number;
  risk?: RiskParams;
  freshTickMode?: FreshTickMode;
  /** Orders must stay valid on-chain at least this long after acceptance (s). */
  minDeadlineS?: number;
  /** ...and at most this long (s). */
  maxDeadlineS?: number;
}

const U64 = (1n << 64n) - 1n;
const U128 = (1n << 128n) - 1n;
const DEC = /^\d{1,39}$/;

class Reject extends Error {}

function snap(t: Tick | null) {
  return t ? { ts: t.ts, price: t.price, conf: t.conf ?? null } : null;
}
function verdict(e: Evaluation) {
  return { state: e.state, reasons: e.reasons, price: e.price, deviationBps: e.deviationBps, confBps: e.confBps, a: snap(e.a), b: snap(e.b) };
}

/**
 * Order intake -> 250ms delayed price fix -> EIP-712 signature.
 *
 * Fail-closed: a signature is produced only when the guard is OPEN at both
 * t_order and t_settle and the audit record has been written. Any error voids the order.
 */
export class SettlementEngine {
  private readonly o: Required<Omit<SettlementEngineOptions, 'chain' | 'relayer'>> & Pick<SettlementEngineOptions, 'chain' | 'relayer'>;
  private readonly inFlight = new Set<string>();
  /** orderHash -> deadline (s). Hashes are never accepted twice. */
  private readonly seen = new Map<Hex, bigint>();
  private lastState: string | null = null;
  risk: RiskParams;

  constructor(opts: SettlementEngineOptions) {
    this.o = {
      settleDelayMs: SETTLE_DELAY_MS,
      freshTickMode: 'both',
      minDeadlineS: 5,
      maxDeadlineS: 600,
      risk: { houseEdgeWad: DEFAULT_RISK.houseEdgeWad, maxProfitMult: DEFAULT_RISK.maxProfitMult, maxLeverage: DEFAULT_RISK.maxLeverage },
      ...opts,
    };
    this.risk = this.o.risk;
  }

  get domain() { return vaultDomain(this.o.chainId, this.o.vault); }
  get signerAddress() { return this.o.signer.address; }

  /** Re-read k / profit cap / max leverage from the vault so previews match the chain. */
  async refreshRisk() {
    if (this.o.chain) this.risk = await this.o.chain.riskParams();
  }

  /** Evaluate "now" and log OPEN/PAUSED/HALTED transitions. Call periodically. */
  observe(): Evaluation {
    const t = this.o.clock.now();
    const ev = this.o.aggregator.evaluate(t);
    const key = `${ev.state}:${ev.reasons.join(',')}`;
    if (key !== this.lastState) {
      this.lastState = key;
      try { this.o.audit.record('state', t, { state: ev.state, reasons: ev.reasons, price: ev.price }); } catch (e) { console.error((e as Error).message); }
    }
    return ev;
  }

  private parse(req: OrderRequest): { order: Order; signature: Hex } {
    const r = req?.order;
    if (!r || typeof r !== 'object') throw new Reject('malformed order');
    if (typeof r.user !== 'string' || !isAddress(r.user)) throw new Reject('bad user address');
    if (typeof r.isLong !== 'boolean' || typeof r.useQueue !== 'boolean') throw new Reject('bad flags');
    if (!Number.isInteger(r.leverage) || !(LEVERAGES as readonly number[]).includes(r.leverage)) throw new Reject('leverage not allowed');
    if (r.leverage > this.risk.maxLeverage) throw new Reject('leverage above max');
    for (const k of ['margin', 'nonce', 'deadline'] as const) {
      if (typeof r[k] !== 'string' || !DEC.test(r[k])) throw new Reject(`bad ${k}`);
    }
    const margin = BigInt(r.margin), nonce = BigInt(r.nonce), deadline = BigInt(r.deadline);
    if (margin <= 0n || margin > U128) throw new Reject('bad margin');
    if (nonce > U64 || deadline > U64) throw new Reject('bad nonce/deadline');
    if (typeof req.signature !== 'string' || !isHex(req.signature) || req.signature.length > 2 + 2 * 1024) throw new Reject('bad signature encoding');
    return {
      order: { user: getAddress(r.user), isLong: r.isLong, leverage: r.leverage, margin, useQueue: r.useQueue, nonce, deadline },
      signature: req.signature,
    };
  }

  private async authorize(order: Order, signature: Hex, nowS: bigint) {
    let recovered: Address | null = null;
    try {
      recovered = await recoverTypedDataAddress({ domain: this.domain, types: ORDER_TYPES, primaryType: 'Order', message: order, signature });
    } catch { /* not a plain ECDSA signature */ }
    if (recovered && recovered === order.user) return;
    const chain = this.o.chain;
    if (chain) {
      if (recovered && (await chain.sessionKeyExpiry(order.user, recovered)) > nowS + BigInt(this.o.minDeadlineS)) return;
      if (await chain.verifyOrderSignature(order, signature).catch(() => false)) return;
    }
    throw new Reject('invalid signature');
  }

  private async precheck(order: Order, orderHash: Hex) {
    if (!this.o.chain) return;
    const s = await this.o.chain.accountState(order.user, orderHash);
    if (s.paused) throw new Reject('vault paused');
    if (s.orderUsed) throw new Reject('order already settled');
    if (order.margin > s.marginCap) throw new Reject('margin above cap');
    if (s.maxQueuedLiability > 0n && s.totalQueued > s.maxQueuedLiability) throw new Reject('payout queue full');
    // Only free balance counts at acceptance. A withdrawal that was already requested could
    // complete before the settlement lands; one requested after this point cannot (the vault
    // delays it and still debits losses from it).
    const available = order.useQueue ? s.queued : s.claimable;
    if (order.margin > available) throw new Reject(order.useQueue ? 'insufficient queue balance' : 'insufficient balance');
  }

  private wait(untilMs: number): Promise<void> {
    return new Promise((r) => this.o.clock.schedule(Math.max(0, untilMs - this.o.clock.now()), r));
  }

  private pruneSeen(nowS: bigint) {
    if (this.seen.size < 20_000) return;
    for (const [h, d] of this.seen) if (d < nowS) this.seen.delete(h);
  }

  async submit(req: OrderRequest): Promise<OrderResponse> {
    const { clock, aggregator, audit } = this.o;
    // (1) The order time and the guard verdict are fixed before anything else happens.
    const tOrder = clock.now();
    const ev0 = aggregator.evaluate(tOrder);
    if (ev0.state !== 'OPEN' || ev0.price === null) {
      return { ok: false, error: ev0.state === 'PAUSED' ? 'market closed' : 'halted', state: ev0.state === 'OPEN' ? 'HALTED' : ev0.state, reasons: ev0.reasons };
    }
    const entryPrice = ev0.price;

    let order: Order, signature: Hex;
    try {
      ({ order, signature } = this.parse(req));
    } catch (e) {
      return { ok: false, error: e instanceof Reject ? e.message : 'malformed order' };
    }
    const nowS = BigInt(Math.floor(tOrder / 1000));
    if (order.deadline < nowS + BigInt(this.o.minDeadlineS)) return { ok: false, error: 'deadline too soon' };
    if (order.deadline > nowS + BigInt(this.o.maxDeadlineS)) return { ok: false, error: 'deadline too far' };

    const orderHash = hashOrder(this.o.chainId, this.o.vault, order);
    if (this.seen.has(orderHash)) return { ok: false, error: 'duplicate order' };
    const userKey = order.user.toLowerCase();
    if (this.inFlight.has(userKey)) return { ok: false, error: 'order already in flight' };
    this.inFlight.add(userKey);

    try {
      // (2) Authorisation and balance checks. Failures here leave no trace on the nonce.
      try {
        await this.authorize(order, signature, nowS);
        await this.precheck(order, orderHash);
      } catch (e) {
        if (e instanceof Reject) return { ok: false, error: e.message };
        console.error('[engine] precheck failed:', (e as Error).message);
        return { ok: false, error: 'precheck unavailable' };
      }
      // Re-check after the awaits: a concurrent request may have used the same hash.
      if (this.seen.has(orderHash)) return { ok: false, error: 'duplicate order' };
      this.pruneSeen(nowS);
      this.seen.set(orderHash, order.deadline);

      // (3)(4) Fix P1 at exactly t_order + delay, read from the ring buffers.
      const tSettle = tOrder + this.o.settleDelayMs;
      await this.wait(tSettle);
      const ev1 = aggregator.evaluate(tSettle);
      const reasons: HaltReason[] = [...ev1.reasons];
      const freshA = aggregator.a.hasTickIn(tOrder, tSettle);
      const freshB = aggregator.b.hasTickIn(tOrder, tSettle);
      const mode = this.o.freshTickMode;
      if (mode === 'both' || (mode === 'any' && !freshA && !freshB)) {
        if (!freshA && !reasons.includes('FEED_A_STALE')) reasons.push('FEED_A_STALE');
        if (!freshB && !reasons.includes('FEED_B_STALE')) reasons.push('FEED_B_STALE');
      }
      const base = {
        orderHash,
        order,
        userSignature: signature,
        tOrder,
        tSettle,
        guardOrder: verdict(ev0),
        guardSettle: verdict(ev1),
        fresh: { a: freshA, b: freshB, mode },
      };
      if (reasons.length > 0 || ev1.price === null) {
        const state = reasons.includes('MARKET_CLOSED') ? 'PAUSED' : 'HALTED';
        audit.record('void', tSettle, { ...base, reasons });
        return { ok: false, error: 'voided: price guard tripped before settlement', state, reasons };
      }
      const exitPrice = ev1.price;

      // (5) Outcome + signature.
      const out = computeOutcome({
        isLong: order.isLong,
        leverage: BigInt(order.leverage),
        margin: order.margin,
        entryPrice,
        exitPrice,
        houseEdgeWad: this.risk.houseEdgeWad,
        maxProfitMult: this.risk.maxProfitMult,
      });
      const settlement: Settlement = { orderHash, entryPrice, exitPrice, orderTime: BigInt(tOrder), settleTime: BigInt(tSettle) };
      const engineSignature = await this.o.signer.signSettlement(this.domain, settlement);
      // The record is durable before the signature leaves the process.
      audit.record('settlement', tSettle, {
        ...base,
        settlement,
        outcome: { win: out.win, profit: out.profit, loss: out.loss, rawWad: out.rawWad },
        risk: { houseEdgeWad: this.risk.houseEdgeWad, maxProfitMult: this.risk.maxProfitMult },
        engineSignature,
        signer: this.o.signer.address,
      });

      // (6) Relay. A relay failure never withholds the signature: anyone may submit it.
      let txHash: Hex | undefined;
      if (this.o.relayer) {
        try {
          txHash = await this.o.relayer.settle(order, signature, settlement, engineSignature);
        } catch (e) {
          console.error('[engine] relay failed:', (e as Error).message.split('\n')[0]);
        }
        try { audit.record('relay', tSettle, { orderHash, txHash: txHash ?? null }); } catch (e) { console.error((e as Error).message); }
      }
      return {
        ok: true,
        orderHash,
        entryPrice: entryPrice.toString(),
        exitPrice: exitPrice.toString(),
        orderTime: tOrder,
        settleTime: tSettle,
        win: out.win,
        profit: out.profit.toString(),
        loss: out.loss.toString(),
        engineSignature,
        ...(txHash ? { txHash } : {}),
      };
    } catch (e) {
      console.error('[engine] settlement error:', (e as Error).message);
      return { ok: false, error: 'internal error', state: 'HALTED' };
    } finally {
      this.inFlight.delete(userKey);
    }
  }
}
