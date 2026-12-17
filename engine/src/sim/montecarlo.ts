/**
 * Monte Carlo of the vault economics, starting from an EMPTY pool.
 *
 *   pnpm sim -- --n 50000 --players 200 --k 0.2 --cap 5 --seed 7 --maxlev 100
 */
import { DEFAULT_RISK, LEVERAGES, USDC, VaultModel, WAD, priceFromNumber, usdcToNumber, type RiskConfig } from '@ibex/shared';
import { gaussian, mulberry32, TRADING_YEAR_S } from '../feeds/simulated';

function arg(name: string, d: number): number {
  const i = process.argv.indexOf(`--${name}`);
  const v = i >= 0 ? Number(process.argv[i + 1]) : d;
  if (!Number.isFinite(v)) throw new Error(`bad --${name}`);
  return v;
}

const N = arg('n', 50_000);
const PLAYERS = arg('players', 200);
const K = arg('k', 0.2);
const CAP = arg('cap', 5);
const SEED = arg('seed', 7);
const MAXLEV = arg('maxlev', 100);
const VOL = arg('vol', 0.45);
const BANKROLL = arg('bankroll', 1000);

const cfg: RiskConfig = {
  ...DEFAULT_RISK,
  maxLeverage: MAXLEV,
  houseEdgeWad: BigInt(Math.round(K * 1e6)) * (WAD / 1_000_000n),
  maxProfitMult: BigInt(CAP),
};
const rnd = mulberry32(SEED);
const vault = new VaultModel(cfg);
const levs = LEVERAGES.filter((l) => l <= MAXLEV);
const users = Array.from({ length: PLAYERS }, (_, i) => `p${i}`);
let deposited = 0n;
for (const u of users) { vault.deposit(u, BigInt(BANKROLL) * USDC); deposited += BigInt(BANKROLL) * USDC; }

const sigma250 = VOL * Math.sqrt(0.25 / TRADING_YEAR_S);
let price = 180;
let maxQueueLen = 0, maxQueued = 0n, maxPool = 0n, rebuys = 0, skipped = 0, queueStakes = 0;
let wins = 0, losses = 0, flats = 0, queuedPositions = 0;
const enqueuedAt = new Map<number, number>();
const waits: number[] = [];
const rows: Record<string, string | number>[] = [];
const fmt = (x: bigint) => usdcToNumber(x).toFixed(2);

const t0 = performance.now();
for (let i = 1; i <= N; i++) {
  const user = users[Math.floor(rnd() * PLAYERS)]!;
  const p0 = price;
  price *= Math.exp(-0.5 * sigma250 ** 2 + sigma250 * gaussian(rnd));
  const leverage = levs[Math.floor(rnd() * levs.length)]!;
  const useQueue = vault.queuedOf(user) > USDC && rnd() < 0.25;
  if (!useQueue && vault.balanceOf(user) < USDC) {
    vault.deposit(user, BigInt(BANKROLL) * USDC);
    deposited += BigInt(BANKROLL) * USDC;
    rebuys++;
  }
  const avail = useQueue ? vault.queuedOf(user) : vault.balanceOf(user);
  const cap = vault.marginCap();
  const max = avail < cap ? avail : cap;
  const margin = BigInt(Math.max(1, Math.floor(rnd() * Number(max))));
  const before = vault.queue.length;
  const headBefore = vault.queueHead;
  try {
    const r = vault.settle({ user, isLong: rnd() < 0.5, leverage, margin, useQueue }, priceFromNumber(p0), priceFromNumber(price));
    if (useQueue) queueStakes++;
    if (r.profit > 0n) wins++; else if (r.loss > 0n) losses++; else flats++;
    if (r.queued > 0n) queuedPositions++;
  } catch {
    skipped++; // QueueFull etc: the engine would refuse this order
  }
  for (let id = before; id < vault.queue.length; id++) enqueuedAt.set(id, i);
  for (let id = headBefore; id < vault.queueHead; id++) {
    const at = enqueuedAt.get(id);
    if (at !== undefined) { waits.push(i - at); enqueuedAt.delete(id); }
  }
  if (vault.pendingEntries > maxQueueLen) maxQueueLen = vault.pendingEntries;
  if (vault.totalQueued > maxQueued) maxQueued = vault.totalQueued;
  if (vault.poolBalance > maxPool) maxPool = vault.poolBalance;
  if (i % Math.max(1, Math.floor(N / 10)) === 0) {
    rows.push({
      positions: i,
      'pool $': fmt(vault.poolBalance),
      'queued $': fmt(vault.totalQueued),
      'queue len': vault.pendingEntries,
      'marginCap $': fmt(vault.marginCap()),
      'net house $': fmt(vault.totalLosses - vault.totalProfits),
    });
  }
}
const ms = performance.now() - t0;

// Solvency invariant: every USDC is either a user balance or in the pool.
let held = vault.poolBalance;
for (const b of vault.balances.values()) held += b;
if (held !== deposited) throw new Error(`INVARIANT BROKEN: held ${held} != deposited ${deposited}`);

waits.sort((a, b) => a - b);
const avgWait = waits.length ? waits.reduce((a, b) => a + b, 0) / waits.length : 0;
const p95 = waits.length ? waits[Math.floor(waits.length * 0.95)]! : 0;
const vol = usdcToNumber(vault.totalVolume);
const net = usdcToNumber(vault.totalLosses - vault.totalProfits);

console.log(`\nIBEX Monte Carlo — ${N} positions, ${PLAYERS} players, k=${K}, profit cap=${CAP}x, max leverage=${MAXLEV}x, vol=${VOL}, seed=${SEED}`);
console.log('pool starts at $0; sigma per 250ms = ' + (sigma250 * 1e4).toFixed(3) + ' bps\n');
console.table(rows);
console.table({
  'positions settled': wins + losses + flats,
  'refused (queue full)': skipped,
  'wins / losses / flat': `${wins} / ${losses} / ${flats}`,
  'margin volume $': vol.toFixed(2),
  'user losses $': fmt(vault.totalLosses),
  'user profits $': fmt(vault.totalProfits),
  'house net $': net.toFixed(2),
  'realised edge (net / losses)': vault.totalLosses > 0n ? ((net / usdcToNumber(vault.totalLosses)) * 100).toFixed(3) + ' %' : 'n/a',
  'realised edge (net / margin volume)': vol > 0 ? ((net / vol) * 100).toFixed(4) + ' %' : 'n/a',
  'final pool $': fmt(vault.poolBalance),
  'max pool $': fmt(maxPool),
  'final queued $': fmt(vault.totalQueued),
  'max queued $': fmt(maxQueued),
  'max queue length': maxQueueLen,
  'positions that queued': queuedPositions,
  'queue entries paid': waits.length,
  'avg wait (positions)': avgWait.toFixed(1),
  'p95 wait (positions)': p95,
  'stakes from queue': queueStakes,
  'player re-buys': rebuys,
  'reward tokens minted': (Number(vault.rewardSupply / 10n ** 12n) / 1e6).toFixed(2),
  'buybackable $': fmt(vault.buybackable()),
  'solvency invariant': 'OK',
  'runtime ms': ms.toFixed(0),
});
