/**
 * Generates deterministic payout test vectors consumed by both the TS tests
 * and the Foundry tests (contracts/test/PayoutMath.t.sol), so the two
 * implementations of the curve can never drift apart.
 */
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { computeOutcome } from '../src/payout';
import { LEVERAGES, USDC, WAD } from '../src/constants';

let seed = 0x1bec5n;
function rnd(mod: bigint): bigint {
  // xorshift64
  seed ^= (seed << 13n) & 0xffffffffffffffffn;
  seed ^= seed >> 7n;
  seed ^= (seed << 17n) & 0xffffffffffffffffn;
  return seed % mod;
}

const vectors = [];
const ks = [0n, WAD / 5n, WAD / 2n];
for (let i = 0; i < 240; i++) {
  const entry = 50_00000000n + rnd(400_00000000n);
  // moves from 0 to ±6%, with a cluster of tiny 250ms-style moves
  const span = i % 3 === 0 ? entry / 16n : entry / 2000n;
  const move = rnd(span * 2n + 1n) - span;
  const exit = i % 40 === 0 ? entry : entry + move;
  const input = {
    isLong: rnd(2n) === 1n,
    leverage: BigInt(LEVERAGES[Number(rnd(BigInt(LEVERAGES.length)))]!),
    margin: 1n + rnd(250n * USDC),
    entryPrice: entry,
    exitPrice: exit > 0n ? exit : 1n,
    houseEdgeWad: ks[i % ks.length]!,
    maxProfitMult: 1n + rnd(8n),
  };
  const out = computeOutcome(input);
  vectors.push({
    isLong: input.isLong,
    leverage: input.leverage.toString(),
    margin: input.margin.toString(),
    entryPrice: input.entryPrice.toString(),
    exitPrice: input.exitPrice.toString(),
    houseEdgeWad: input.houseEdgeWad.toString(),
    maxProfitMult: input.maxProfitMult.toString(),
    loss: out.loss.toString(),
    profit: out.profit.toString(),
  });
}
const path = fileURLToPath(new URL('../vectors/payout.json', import.meta.url));
writeFileSync(path, JSON.stringify({ vectors }, null, 1) + '\n');
console.log(`wrote ${vectors.length} vectors -> ${path}`);
