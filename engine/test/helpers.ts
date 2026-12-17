import { ORDER_TYPES, vaultDomain, type Order, type OrderRequest } from '@ibex/shared';
import { privateKeyToAccount } from 'viem/accounts';
import type { Address, Hex } from 'viem';
import { Aggregator } from '../src/aggregator';
import { AuditLog, MemorySink } from '../src/auditLog';
import { FakeClock } from '../src/clock';
import { SettlementEngine, type SettlementEngineOptions } from '../src/settlement';
import { LocalKeySigner } from '../src/signer';
import type { GuardOptions } from '../src/guard';

/** Thursday 2026-12-17 10:00:00 New York (regular session). */
export const T_OPEN = Date.UTC(2026, 11, 17, 15, 0, 0);
/** Saturday 2026-12-19 10:00:00 New York. */
export const T_WEEKEND = Date.UTC(2026, 11, 19, 15, 0, 0);

export const CHAIN_ID = 31337;
export const VAULT: Address = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
export const ENGINE_KEY: Hex = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';
export const alice = privateKeyToAccount('0xac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80');
export const mallory = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a');

export const px = (usd: number) => BigInt(Math.round(usd * 1e8));

export function rig(start = T_OPEN, guard: Partial<GuardOptions> = {}, extra: Partial<SettlementEngineOptions> = {}) {
  const clock = new FakeClock(start);
  const aggregator = new Aggregator(guard);
  const sink = new MemorySink();
  const signer = new LocalKeySigner(ENGINE_KEY);
  const engine = new SettlementEngine({
    clock, aggregator, signer, audit: new AuditLog(sink), chainId: CHAIN_ID, vault: VAULT, ...extra,
  });
  /** Push one tick on both feeds at the current fake time. */
  const tick = (a: number, b = a, confBps = 2) => {
    aggregator.onTickA({ ts: clock.now(), price: px(a) });
    aggregator.onTickB({ ts: clock.now(), price: px(b), conf: (px(b) * BigInt(Math.round(confBps * 100))) / 1_000_000n });
  };
  return { clock, aggregator, sink, signer, engine, tick };
}

let nonce = 1n;
export function makeOrder(clockNow: number, over: Partial<Order> = {}): Order {
  return {
    user: alice.address,
    isLong: true,
    leverage: 100,
    margin: 100_000_000n,
    useQueue: false,
    nonce: nonce++,
    deadline: BigInt(Math.floor(clockNow / 1000) + 60),
    ...over,
  };
}

export async function signOrder(order: Order, account = alice): Promise<Hex> {
  return account.signTypedData({ domain: vaultDomain(CHAIN_ID, VAULT), types: ORDER_TYPES, primaryType: 'Order', message: order });
}

export function toRequest(order: Order, signature: Hex): OrderRequest {
  return {
    order: {
      user: order.user, isLong: order.isLong, leverage: order.leverage, useQueue: order.useQueue,
      margin: order.margin.toString(), nonce: order.nonce.toString(), deadline: order.deadline.toString(),
    },
    signature,
  };
}

export async function request(clockNow: number, over: Partial<Order> = {}, account = alice) {
  const order = makeOrder(clockNow, over);
  return { order, req: toRequest(order, await signOrder(order, account)) };
}
