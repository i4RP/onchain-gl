/**
 * Local end-to-end check: anvil + deployed contracts + a running engine.
 *   pnpm dev:chain   |   pnpm deploy:local   |   IGNORE_MARKET_HOURS=1 RPC_URL=... RELAYER_KEY=... pnpm dev:engine
 *   pnpm --filter @ibex/engine e2e
 */
import { readFileSync } from 'node:fs';
import { createPublicClient, createWalletClient, http, parseAbi, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import { foundry } from 'viem/chains';
import { ORDER_TYPES, erc20Abi, rewardTokenAbi, vaultAbi, vaultDomain, type OrderRequest, type OrderResponse } from '@ibex/shared';

const ENGINE = process.env.ENGINE_URL ?? 'http://localhost:8787';
const RPC = process.env.RPC_URL ?? 'http://127.0.0.1:8545';
const d = JSON.parse(readFileSync(new URL('../../deployments/31337.json', import.meta.url), 'utf8')) as Record<string, Address>;
const user = privateKeyToAccount('0x5de4111afa1a4b94908f83103eb1f1706367c2e68ca870fc3fb9a804cdab365a'); // anvil #2
const pub = createPublicClient({ chain: foundry, transport: http(RPC) });
const wallet = createWalletClient({ account: user, chain: foundry, transport: http(RPC) });
const extraAbi = parseAbi(['function totalUserFunds() view returns (uint256)']);
const U = 1_000_000n;

const vault = { address: d.vault!, abi: vaultAbi } as const;
async function tx(hash: Hex) {
  const r = await pub.waitForTransactionReceipt({ hash });
  if (r.status !== 'success') throw new Error(`tx reverted ${hash}`);
}
async function order(signer: { signTypedData: typeof user.signTypedData }, isLong: boolean, leverage: number, margin: bigint, useQueue = false) {
  const o = { user: user.address, isLong, leverage, margin, useQueue, nonce: BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)), deadline: BigInt(Math.floor(Date.now() / 1000) + 90) };
  const signature = await signer.signTypedData({ domain: vaultDomain(31337, d.vault!), types: ORDER_TYPES, primaryType: 'Order', message: o });
  const body: OrderRequest = { order: { ...o, margin: o.margin.toString(), nonce: o.nonce.toString(), deadline: o.deadline.toString() }, signature };
  const t0 = Date.now();
  const res = (await (await fetch(`${ENGINE}/order`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).json()) as OrderResponse;
  return { res, ms: Date.now() - t0 };
}
function assert(c: unknown, msg: string): asserts c {
  if (!c) throw new Error(`ASSERT FAILED: ${msg}`);
  console.log(`  ok  ${msg}`);
}

const status = await (await fetch(`${ENGINE}/status`)).json();
console.log('engine:', status.state, 'price', Number(status.price) / 1e8, 'signer', status.signer);
assert(status.state === 'OPEN', 'engine is OPEN');
assert((await pub.readContract({ ...vault, functionName: 'signer' })).toLowerCase() === status.signer.toLowerCase(), 'engine signer matches vault signer');

await tx(await wallet.writeContract({ address: d.usdc!, abi: erc20Abi, functionName: 'mint', args: [user.address, 1000n * U] }));
await tx(await wallet.writeContract({ address: d.usdc!, abi: erc20Abi, functionName: 'approve', args: [d.vault!, 1000n * U] }));
await tx(await wallet.writeContract({ ...vault, functionName: 'deposit', args: [500n * U] }));
const before = await pub.readContract({ ...vault, functionName: 'claimableBalance', args: [user.address] });

let wins = 0, losses = 0, net = 0n, relayed = 0;
for (let i = 0; i < 10; i++) {
  const { res, ms } = await order(user, i % 2 === 0, 100, 20n * U);
  if (!res.ok) { console.log('  rejected:', res.error); continue; }
  if (res.txHash) { await tx(res.txHash); relayed++; }
  const pnl = BigInt(res.profit) - BigInt(res.loss);
  net += pnl; if (pnl > 0n) wins++; else if (pnl < 0n) losses++;
  console.log(`  #${i} ${i % 2 === 0 ? 'long ' : 'short'} ${Number(res.entryPrice) / 1e8} -> ${Number(res.exitPrice) / 1e8}  pnl ${Number(pnl) / 1e6}  (${ms}ms, settle-order=${res.settleTime - res.orderTime}ms)`);
}
assert(relayed > 0, `engine relayed ${relayed} settlements on-chain`);

// A tampered order must be refused.
const bad = await order(privateKeyToAccount(generatePrivateKey()), true, 100, 20n * U);
assert(!bad.res.ok, `order signed by a stranger is rejected (${!bad.res.ok && bad.res.error})`);

// Session key: registered on-chain, then signs orders without the wallet.
const sk = privateKeyToAccount(generatePrivateKey());
await tx(await wallet.writeContract({ ...vault, functionName: 'setSessionKey', args: [sk.address, BigInt(Math.floor(Date.now() / 1000) + 3600)] }));
const viaKey = await order(sk, true, 50, 5n * U);
assert(viaKey.res.ok, 'order signed by a registered session key is accepted');
if (viaKey.res.ok && viaKey.res.txHash) { await tx(viaKey.res.txHash); net += BigInt(viaKey.res.profit) - BigInt(viaKey.res.loss); }

const [claimable, queued, pool, totalQueued, held, userFunds, locked, bal] = await Promise.all([
  pub.readContract({ ...vault, functionName: 'claimableBalance', args: [user.address] }),
  pub.readContract({ ...vault, functionName: 'queuedOf', args: [user.address] }),
  pub.readContract({ ...vault, functionName: 'poolBalance' }),
  pub.readContract({ ...vault, functionName: 'totalQueued' }),
  pub.readContract({ address: d.usdc!, abi: erc20Abi, functionName: 'balanceOf', args: [d.vault!] }),
  pub.readContract({ address: d.vault!, abi: extraAbi, functionName: 'totalUserFunds' }),
  pub.readContract({ address: d.token!, abi: rewardTokenAbi, functionName: 'lockedOf', args: [user.address] }),
  pub.readContract({ address: d.token!, abi: rewardTokenAbi, functionName: 'balanceOf', args: [user.address] }),
]);
console.log({ wins, losses, net: Number(net) / 1e6, claimable: Number(claimable) / 1e6, queued: Number(queued) / 1e6, pool: Number(pool) / 1e6, totalQueued: Number(totalQueued) / 1e6, rewardLocked: Number(locked) / 1e18, rewardBalance: Number(bal) / 1e18 });
assert(held === userFunds + pool, 'solvency: USDC held == user funds + pool');
assert(claimable + queued - before === net, 'on-chain balance + queue changed by exactly the signed PnL');
if (losses > 0) assert(locked + bal > 0n, 'losses minted reward tokens');

// Withdrawal path (60s delay on local deploy): request moves funds to pending.
await tx(await wallet.writeContract({ ...vault, functionName: 'requestWithdraw', args: [10n * U] }));
const [pAmt] = await pub.readContract({ ...vault, functionName: 'pendingWithdrawal', args: [user.address] });
assert(pAmt === 10n * U, 'withdrawal request is pending');
console.log('E2E OK');
