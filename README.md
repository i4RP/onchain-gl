# ONCHAIN — small games, settled on-chain

**onchain.gl** is a collection of small on-chain games. The first one is **IBEX**: pick long or short on NVIDIA (NVDA), up to 100×, and the round settles at the price **250 ms** later.

Open source under MIT. Operated by BITCESSING LLC.

> **Read this first.** IBEX is an experimental, **unaudited** game. It is not financial advice, not an investment product, and not an offer or solicitation of any security or derivative. You can lose your whole stake in a quarter of a second, and queued payouts may never be paid. See [Disclaimer](#disclaimer).

```
/
├── contracts/   Foundry — PayoutVault, LossRewardToken, PayoutMath, buyback adapter
├── engine/      Node/TypeScript — 2-feed aggregation, 250 ms settlement, fail-closed guard, EIP-712 signer
├── web/         Next.js (App Router) + Tailwind — the ONCHAIN hub and the IBEX game
├── shared/      Types, payout math, EIP-712 definitions, reference vault model, market calendar
└── scripts/     Local deploy
```

## How a round works

1. The player deposits USDC into `PayoutVault` and signs an EIP-712 `Order` (side, leverage, stake). A browser session key can sign orders so each tap needs no wallet popup; a session key can never withdraw.
2. The engine receives the order at `t_order`, checks the guard, and records `P0`.
3. At exactly `t_order + 250 ms` the engine checks the guard again and reads `P1`. If anything is off, the order is void and **nothing is signed**.
4. The engine signs an EIP-712 `Settlement` and relays `settlePosition(order, userSig, settlement, engineSig)`. The contract verifies both signatures and does all the accounting.

### Payout curve

```
delta = (P1 − P0) / P0          raw = +L·delta (long)   −L·delta (short)

raw ≤ 0   loss   = min(M, M · −raw)                     rest of the margin stays with the player
raw > 0   profit = min(M · maxProfitMult, M·raw / (1 + k·raw))
```

Defaults: `k = 0.20`, `maxProfitMult = 5`. The curve is implemented twice — `shared/src/payout.ts` and `contracts/src/PayoutMath.sol` — and both are tested against the same 240 committed vectors (`shared/vectors/payout.json`), so they cannot drift apart.

### Zero-start pool and FIFO payout queue

- `poolBalance` starts at 0. Losses flow into it; profits are paid out of it.
- If the pool cannot cover a profit, the unpaid part becomes a `PendingPayout` at the back of a FIFO queue. A new winner never jumps ahead of an existing queue.
- Every loss (and anyone calling `processQueue`) pays the queue head-first.
- A queued payout can be staked as margin for a new round (`Order.useQueue`). Losing it cancels the IOU; no USDC moves.
- Solvency invariant, checked by a Foundry invariant test and by the local e2e: `USDC held == Σ user balances + Σ pending withdrawals + poolBalance`. Queue entries are unfunded IOUs.

### Loss mining, buyback and burn

- Each loss mints `LossRewardToken` (default 1 token per $10 lost, capped supply, zero initial supply), with linear vesting (default 30 days; set to 0 for instant).
- `buybackAndBurn()` spends pool surplus above `safetyReserve` — only while the queue is empty — through a swap adapter, and burns what it buys.

### Fail-closed guard

The engine refuses to sign when any of these is true:

| Condition | State | Default |
| --- | --- | --- |
| Outside 09:30–16:00 America/New_York, weekends, NYSE holidays | `PAUSED` | calendar in `shared/src/market.ts` (unknown years are closed) |
| The two feeds disagree | `HALTED` | > 0.15% |
| Either feed is stale | `HALTED` | > 2000 ms |
| Pyth `conf / price` too wide | `HALTED` | > 0.20% |
| Manual circuit breaker, bad price, any internal error | `HALTED` | — |

Feed A is a pluggable equity WebSocket (`PriceFeedProvider`: Alpaca or Polygon). Feed B is Pyth Hermes `Equity.US.NVDA/USD`. Every decision is written to a deterministic JSONL audit log (`logs/audit-YYYY-MM-DD.jsonl`), and signing sits behind a `Signer` interface so the engine can move into an AWS Nitro Enclave or KMS later.

On-chain limits: leverage ∈ {1, 2, 5, 10, 25, 50, 100}, stake cap `min(maxMargin, max(bootstrapMarginCap, pool × maxMarginPoolBps))` (defaults $250 / $25 / 5%), a cap on total queued liability, a 60 s withdrawal delay so an order in flight always settles, and `pause()`.

## Run it locally

Requirements: Node ≥ 22, pnpm, [Foundry](https://getfoundry.sh).

```bash
git clone --recurse-submodules <this repo> && cd onchain-gl
pnpm install

pnpm test          # shared + engine + web typecheck + forge test
pnpm sim           # Monte Carlo of pool / queue behaviour
```

Play-money demo (no chain, no engine):

```bash
pnpm dev:web       # http://localhost:3000
```

Full stack on a local chain:

```bash
pnpm dev:chain                                   # 1. anvil
pnpm deploy:local                                # 2. MockUSDC + token + vault, writes web/.env.local
IGNORE_MARKET_HOURS=1 RPC_URL=http://127.0.0.1:8545 \
  RELAYER_KEY=0x7c852118294e51e653712a81e05800f419141751be58f605c371e15141b007a6 \
  pnpm dev:engine                                # 3. engine with simulated feeds (anvil key #3 pays gas)
pnpm dev:web                                     # 4. web in live mode
pnpm --filter @ibex/engine e2e                   # optional: scripted end-to-end check
```

On chain 31337 the web app offers an unlocked anvil account, so the whole flow works without a wallet extension. All configuration is listed in [`.env.example`](.env.example).

### Deploying for real

```bash
cd contracts
ENGINE_SIGNER=0x… USDC_ADDRESS=0x… OWNER=0x<multisig> \
  forge script script/Deploy.s.sol --rpc-url $RPC_URL --account <keystore> --broadcast --verify
```

Then run the engine with `NODE_ENV=production` (it refuses simulated feeds, missing keys, and `IGNORE_MARKET_HOURS`), and set the `NEXT_PUBLIC_*` variables for the web app. If `OWNER` differs from the deployer, the owner must call `acceptOwnership()` on both contracts.

## Running under $45 a month

| Item | Choice | Monthly |
| --- | --- | --- |
| Chain | Base (or Arbitrum One) | gas only |
| Engine host | One small VM — Fly.io shared-cpu-1x 256 MB (`engine/fly.toml`) or similar | ~$3–5 |
| Feed A | Alpaca free IEX WebSocket | $0 |
| Feed B | Pyth Hermes public endpoint | $0 |
| RPC | Public endpoint or a free provider tier | $0 |
| Web | Static-friendly Next.js on a free hosting tier | $0 |
| Domain | `onchain.gl` | ~$4–6 |
| **Fixed total** | | **~$7–11** |

The variable part is relayer gas. `settlePosition` uses about 180k gas (median in `forge test --gas-report`). Monthly gas ≈ `rounds × 180,000 × L2 gas price + L1 data fee`; check the current price on your chain and set a relayer budget so `fixed + gas ≤ $45`. Keep the relayer wallet small — when it runs dry the engine keeps signing but stops relaying, which is the safe failure.

Free IEX data is thin: it covers a small share of NVDA volume. With sparse ticks more rounds are voided by the freshness rule (`FRESH_TICK_MODE`). A consolidated (SIP) feed fixes that but costs more than the whole budget.

## Things you should know before launching

- **At 250 ms, `k = 0.20` is almost no edge.** A typical round has `raw` around 0.01–0.03, so `1 + k·raw` trims profits by a fraction of a percent. In `pnpm sim` the pool behaves like a zero-sum random walk and the queue grows in most runs. The edge only bites at larger `raw`. Raise `k` (e.g. `pnpm sim -- --k 5`) or add a spread/fee if the pool is supposed to grow.
- **The engine is trusted.** It decides prices. Players trust the operator to report them honestly; the two-feed guard and the audit log make this checkable, not trustless.
- **Latency.** Someone with a faster view of NVDA than the engine's feeds can win systematically. The 250 ms delay narrows this; it does not remove it.
- **Regulation.** A leveraged game on the price of a listed stock may be treated as a derivative, a security-based swap, or gambling depending on the jurisdiction, and offering it to the public can require registration or be prohibited outright. Get legal advice before running the live game with real money, and before accepting players from any given country.

## Disclaimer

This software is provided "as is" under the MIT licence, without warranty of any kind. Nothing in this repository or on onchain.gl is financial, investment, legal or tax advice, or an offer or solicitation to buy or sell any financial product.

- **Smart-contract risk.** The contracts are unaudited. Bugs, exploits, oracle or feed failures, chain outages and key compromise can cause total loss of deposited funds.
- **Payout risk.** Winnings are paid only from other players' losses. Queued payouts are unfunded claims and may never be paid. Reward tokens have no promised value.
- **Regulatory risk.** You are solely responsible for complying with the laws that apply to you, whether you play, deploy, or operate this software.

## Licence

[MIT](LICENSE) © 2026 BITCESSING LLC
