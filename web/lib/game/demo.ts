'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_RISK,
  LEVERAGES,
  USDC,
  VaultModel,
  priceFromNumber,
  usdcFromNumber,
  usdcToNumber,
  SETTLE_DELAY_MS,
} from '@ibex/shared';
import { PriceStore, type Game, type GameSnapshot, type Round } from './types';

const ME = 'you';
const BOTS = ['b1', 'b2', 'b3', 'b4', 'b5', 'b6'];
const TICK_MS = 100;
/** Per-tick volatility; livelier than real NVDA so a 250ms round is visible in a demo. */
const SIGMA = 0.00024;
/** Share of ticks on which the tape actually prints a new price. */
const PRINT_PROB = 0.4;

function gauss() {
  let u = 0;
  while (u === 0) u = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * Math.random());
}
const tok = (n: bigint) => Number(n) / 1e18;

/**
 * In-browser demo: a simulated NVDA feed and the same accounting model the
 * contract implements (VaultModel), with a few bots so the pool and the FIFO
 * queue move. Play money only; nothing touches a chain.
 */
export function useDemoGame(): Game {
  const prices = useMemo(() => new PriceStore(), []);
  const model = useMemo(() => {
    const m = new VaultModel(DEFAULT_RISK);
    m.deposit(ME, 1_000n * USDC);
    for (const b of BOTS) m.deposit(b, 5_000n * USDC);
    return m;
  }, []);
  const [, bump] = useState(0);
  const [rounds, setRounds] = useState<Round[]>([]);
  const [busy, setBusy] = useState(false);
  const [wallet, setWallet] = useState(0);
  const busyRef = useRef(false);

  useEffect(() => {
    let p = 174.2 + Math.random() * 4;
    const now = Date.now();
    for (let i = 300; i > 0; i--) {
      if (Math.random() < PRINT_PROB) p *= 1 + gauss() * SIGMA;
      prices.push({ ts: now - i * TICK_MS, price: p });
    }
    const feed = setInterval(() => {
      if (Math.random() < PRINT_PROB) p *= 1 + gauss() * SIGMA;
      prices.push({ ts: Date.now(), price: p });
    }, TICK_MS);
    const bots = setInterval(() => {
      const t = Date.now();
      const p0 = prices.at(t - SETTLE_DELAY_MS);
      const p1 = prices.latest();
      if (!p0 || !p1) return;
      const user = BOTS[Math.floor(Math.random() * BOTS.length)]!;
      const cap = model.marginCap();
      const want = usdcFromNumber(2 + Math.random() * 23);
      const margin = want < cap ? want : cap;
      if (model.balanceOf(user) < margin) model.deposit(user, 1_000n * USDC);
      try {
        model.settle(
          {
            user,
            isLong: Math.random() < 0.5,
            leverage: LEVERAGES[3 + Math.floor(Math.random() * 4)]!,
            margin,
            useQueue: false,
          },
          priceFromNumber(p0),
          priceFromNumber(p1),
        );
        bump((v) => v + 1);
      } catch {
        /* queue full etc. */
      }
    }, 900);
    return () => {
      clearInterval(feed);
      clearInterval(bots);
    };
  }, [model, prices]);

  const place = useCallback(
    async (isLong: boolean, leverage: number, margin: number, useQueue: boolean) => {
      if (busyRef.current) throw new Error('A round is already settling');
      const entry = prices.latest();
      if (!entry) throw new Error('No price yet');
      const m = usdcFromNumber(margin);
      if (m <= 0n) throw new Error('Enter a stake');
      if (m > model.marginCap()) throw new Error('Stake is above the current cap');
      if (m > (useQueue ? model.queuedOf(ME) : model.balanceOf(ME))) throw new Error('Insufficient balance');
      busyRef.current = true;
      setBusy(true);
      const ts = Date.now();
      try {
        await new Promise((r) => setTimeout(r, SETTLE_DELAY_MS));
        const exit = prices.latest() ?? entry;
        const r = model.settle({ user: ME, isLong, leverage, margin: m, useQueue }, priceFromNumber(entry), priceFromNumber(exit));
        const round: Round = {
          id: `${ts}`,
          ts,
          settleTs: ts + SETTLE_DELAY_MS,
          isLong,
          leverage,
          margin,
          useQueue,
          entry,
          exit,
          pnl: usdcToNumber(r.profit) - usdcToNumber(r.loss),
          paidNow: usdcToNumber(r.paidNow),
          queued: usdcToNumber(r.queued),
          reward: tok(r.rewardMinted),
        };
        setRounds((rs) => [round, ...rs].slice(0, 30));
        return round;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    [model, prices],
  );

  const cfg = model.cfg;
  const queued = model.queuedOf(ME);
  const snap: GameSnapshot = {
    mode: 'demo',
    connected: true,
    address: undefined,
    wrongChain: false,
    state: 'OPEN',
    reasons: [],
    marketOpen: true,
    balance: usdcToNumber(model.balanceOf(ME)),
    queued: usdcToNumber(queued),
    ahead: queued > 0n ? usdcToNumber(model.aheadOf(ME)) : null,
    pendingWithdrawal: null,
    walletUsdc: wallet,
    pool: usdcToNumber(model.poolBalance),
    totalQueued: usdcToNumber(model.totalQueued),
    queueEntries: model.pendingEntries,
    marginCap: usdcToNumber(model.marginCap()),
    reward: {
      balance: tok(model.rewardOf(ME)),
      locked: 0,
      releasable: 0,
      supply: tok(model.rewardSupply),
      cap: tok(cfg.rewardCap),
      burned: 0,
    },
    buybackable: usdcToNumber(model.buybackable()),
    totalBuybackUsdc: 0,
    positions: 0,
    cfg: {
      leverages: [...LEVERAGES],
      maxLeverage: cfg.maxLeverage,
      houseEdge: Number(cfg.houseEdgeWad) / 1e18,
      maxProfitMult: Number(cfg.maxProfitMult),
      rewardPerUsd: Number(cfg.rewardPerUsdc) / 1e18,
      withdrawDelaySec: 0,
      symbol: 'IBEXP',
    },
    rounds,
    busy,
    oneTap: true,
  };

  const actions = useMemo(
    () => ({
      place,
      async deposit(amount: number) {
        if (amount > wallet) throw new Error('Not enough demo USDC in wallet');
        setWallet((w) => w - amount);
        model.deposit(ME, usdcFromNumber(amount));
        bump((v) => v + 1);
      },
      async withdraw(amount: number) {
        model.withdraw(ME, usdcFromNumber(amount));
        setWallet((w) => w + amount);
        bump((v) => v + 1);
      },
      async completeWithdraw() {},
      async cancelWithdraw() {},
      async enableOneTap() {},
      connect() {},
      disconnect() {},
      async faucet() {
        setWallet((w) => w + 1000);
      },
      async releaseRewards() {},
      async processQueue() {
        model.processQueue(32);
        bump((v) => v + 1);
      },
    }),
    [place, model, wallet],
  );

  return { snap, prices, actions };
}
