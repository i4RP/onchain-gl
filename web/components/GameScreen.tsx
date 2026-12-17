'use client';

import { AnimatePresence, motion, useReducedMotion } from 'motion/react';
import Link from 'next/link';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { previewOutcome } from '@ibex/shared';
import { appleSpring, haptic } from '@/lib/spring';
import { shortAddr, signedUsd, tokens, usd } from '@/lib/format';
import { REASON_TEXT, type Game, type PriceStore, type Round } from '@/lib/game/types';
import { LeverageDial } from './LeverageDial';
import { IbexMark } from './Logo';
import { RidgeChart } from './RidgeChart';
import { Sheet } from './Sheet';
import { QueueSheet, RewardsSheet, WalletSheet } from './Sheets';
import { StateBadge } from './StateBadge';

type SheetName = 'wallet' | 'queue' | 'rewards' | null;
const CHIPS = [1, 5, 10, 25];

function Price({ prices }: { prices: PriceStore }) {
  const p = useSyncExternalStore(prices.subscribe, prices.latest, () => null);
  if (p === null) return <span className="t-display tnum text-faint">—</span>;
  const [int, frac] = usd(p).split('.');
  return (
    <span className="t-display tnum" aria-label={`NVDA ${usd(p)} dollars`}>
      <span className="mr-0.5 align-[0.5em] text-[0.45em] font-medium text-muted">$</span>
      {int}
      <span className="text-muted">.{frac}</span>
    </span>
  );
}

function Stat({ label, value, sub, onOpen }: { label: string; value: string; sub?: string; onOpen: () => void }) {
  return (
    <button type="button" onClick={onOpen} className="press card flex min-w-0 flex-col items-start px-3.5 py-3 text-left">
      <span className="t-label text-faint">{label}</span>
      <span className="tnum mt-1 w-full truncate text-[1.0625rem] font-semibold tracking-[-0.01em]">{value}</span>
      {sub && <span className="t-caption w-full truncate text-faint">{sub}</span>}
    </button>
  );
}

export function GameScreen({ game, onToggleMode, canGoLive }: { game: Game; onToggleMode?: () => void; canGoLive: boolean }) {
  const { snap, prices, actions } = game;
  const reduce = useReducedMotion();
  const [sheet, setSheet] = useState<SheetName>(null);
  const [leverage, setLeverage] = useState(25);
  const [stake, setStake] = useState('5');
  const [fromQueue, setFromQueue] = useState(false);
  const [pendingTs, setPendingTs] = useState<number | null>(null);
  const [result, setResult] = useState<{ round: Round; key: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const useQueue = fromQueue && snap.queued > 0;
  const source = useQueue ? snap.queued : snap.balance;
  const maxStake = Math.max(0, Math.min(snap.marginCap, source));
  const m = Number(stake);
  const lev = Math.min(leverage, snap.cfg.maxLeverage);
  useEffect(() => {
    if (fromQueue && snap.queued <= 0) setFromQueue(false);
  }, [fromQueue, snap.queued]);

  let blocker: string | null = null;
  if (snap.state === 'PAUSED') blocker = 'US market is closed. Rounds run 9:30–16:00 ET on trading days.';
  else if (snap.state === 'HALTED') blocker = snap.reasons[0] ? `Halted: ${REASON_TEXT[snap.reasons[0]]}.` : 'Halted: no connection to the price engine.';
  else if (!snap.connected) blocker = null;
  else if (snap.wrongChain) blocker = 'Your wallet is on a different network.';
  else if (!(m > 0)) blocker = 'Enter a stake.';
  else if (m > snap.marginCap + 1e-9) blocker = `Stake limit is $${usd(snap.marginCap)} right now.`;
  else if (m > source + 1e-9) blocker = useQueue ? 'More than your queued payout.' : 'Not enough balance. Deposit to continue.';
  const canTrade = snap.connected && snap.state === 'OPEN' && !blocker && !snap.busy;

  const up = previewOutcome(true, lev, m || 0, 0.05, snap.cfg.houseEdge, snap.cfg.maxProfitMult);
  const down = previewOutcome(true, lev, m || 0, -0.05, snap.cfg.houseEdge, snap.cfg.maxProfitMult);

  const go = async (isLong: boolean) => {
    if (!canTrade) return;
    setError(null);
    setPendingTs(Date.now());
    try {
      const round = await actions.place(isLong, lev, m, useQueue);
      // Sight and touch on the same frame.
      haptic(round.pnl > 0 ? [10, 40, 14] : 12);
      setResult({ round, key: Date.now() });
      if (hideTimer.current) clearTimeout(hideTimer.current);
      hideTimer.current = setTimeout(() => setResult(null), 2600);
    } catch (e) {
      setError((e instanceof Error ? e.message : String(e)).split('\n')[0]!.slice(0, 140));
    } finally {
      setPendingTs(null);
    }
  };

  const r = result?.round;
  const tone = r ? (r.pnl > 0 ? 'text-up' : r.pnl < 0 ? 'text-down' : 'text-muted') : '';

  return (
    <div className="min-h-dvh">
      <header className="glass edge-fade sticky top-0 z-30 pt-[env(safe-area-inset-top)]">
        <div className="mx-auto flex h-14 w-full max-w-[30rem] items-center justify-between px-4 lg:max-w-[64rem]">
        <Link href="/" className="press -ml-2 flex h-10 items-center gap-1.5 rounded-full px-2 text-[0.9375rem] font-medium text-muted">
          <svg width="9" height="15" viewBox="0 0 9 15" aria-hidden>
            <path d="M7.5 1.5l-6 6 6 6" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
          Games
        </Link>
        <div className="flex items-center gap-2">
          <StateBadge state={snap.state} demo={snap.mode === 'demo'} />
          {snap.mode === 'live' && (
            <button type="button" onClick={() => (snap.connected ? setSheet('wallet') : actions.connect())} className="press h-8 rounded-full bg-ink px-3.5 text-[0.8125rem] font-semibold text-black">
              {snap.connected ? shortAddr(snap.address) : 'Connect'}
            </button>
          )}
        </div>
        </div>
      </header>

      <main className="mx-auto w-full max-w-[30rem] px-4 pb-10 lg:max-w-[64rem] lg:grid lg:grid-cols-[1fr_24rem] lg:gap-8 lg:pt-4">
        <section aria-label="Price">
          <div className="flex items-center gap-2 pt-5 text-muted">
            <IbexMark size={20} />
            <span className="text-[0.9375rem] font-medium">IBEX</span>
            <span className="text-faint">·</span>
            <span className="text-[0.9375rem]">NVDA / USD</span>
          </div>
          <div className="mt-1 flex items-end justify-between gap-3">
            <Price prices={prices} />
            <AnimatePresence mode="popLayout">
              {r && (
                <motion.div
                  key={result!.key}
                  role="status"
                  aria-live="polite"
                  initial={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.8, filter: 'blur(10px)', y: 10 }}
                  animate={reduce ? { opacity: 1 } : { opacity: 1, scale: 1, filter: 'blur(0px)', y: 0 }}
                  exit={reduce ? { opacity: 0 } : { opacity: 0, scale: 0.92, filter: 'blur(8px)' }}
                  transition={reduce ? { duration: 0.15 } : appleSpring(0.36, 0.8)}
                  style={{ transformOrigin: '100% 100%' }}
                  className="pointer-events-none min-w-0 pb-1 text-right"
                >
                  <div className={`tnum text-[1.75rem] font-semibold leading-none tracking-[-0.03em] ${tone}`}>{signedUsd(r.pnl)}</div>
                  <div className="t-caption tnum mt-1 truncate text-muted">
                    {r.pnl > 0
                      ? r.queued > 0
                        ? `$${usd(r.queued)} queued`
                        : 'Paid to balance'
                      : r.pnl < 0
                        ? `+${tokens(r.reward)} ${snap.cfg.symbol}`
                        : 'No move'}
                    {' · '}
                    {r.isLong ? 'Long' : 'Short'} {r.leverage}×
                  </div>
                </motion.div>
              )}
            </AnimatePresence>
          </div>

          <div className="relative -mx-4 mt-2 h-44 sm:h-56 lg:mx-0 lg:h-80">
            <RidgeChart prices={prices} rounds={snap.rounds} pendingTs={pendingTs} dimmed={snap.state !== 'OPEN'} />
          </div>

          <div className="mt-3 grid grid-cols-3 gap-2">
            <Stat label="Balance" value={`$${usd(snap.balance)}`} sub={snap.pendingWithdrawal ? 'Withdrawal pending' : 'Deposit · Withdraw'} onOpen={() => setSheet('wallet')} />
            <Stat label="Queue" value={`$${usd(snap.queued)}`} sub={`Pool $${usd(snap.pool, 0)}`} onOpen={() => setSheet('queue')} />
            <Stat label={snap.cfg.symbol} value={tokens(snap.reward.balance + snap.reward.locked)} sub="Loss rewards" onOpen={() => setSheet('rewards')} />
          </div>
        </section>

        <section aria-label="Place a round" className="mt-5 lg:mt-5">
          <div className="card p-4">
            <div className="flex items-baseline justify-between px-1">
              <span className="t-label text-faint">Stake</span>
              {snap.queued > 0 && (
                <div className="flex gap-1 rounded-lg bg-white/8 p-0.5" role="radiogroup" aria-label="Stake source">
                  {[false, true].map((q) => (
                    <button key={String(q)} type="button" role="radio" aria-checked={useQueue === q} onClick={() => setFromQueue(q)} className={`press rounded-md px-2.5 py-1 text-[0.75rem] font-medium ${useQueue === q ? 'bg-white/16 text-ink' : 'text-muted'}`}>
                      {q ? 'Queue' : 'Balance'}
                    </button>
                  ))}
                </div>
              )}
            </div>
            <div className="mt-1 flex items-center gap-2 px-1">
              <span className="text-[1.75rem] font-semibold text-faint">$</span>
              <input
                type="number"
                inputMode="decimal"
                min="0"
                value={stake}
                onChange={(e) => setStake(e.target.value)}
                aria-label="Stake in USDC"
                className="tnum w-full min-w-0 bg-transparent text-[1.75rem] font-semibold tracking-[-0.03em] outline-none"
              />
            </div>
            <div className="mt-2 flex gap-1.5">
              {CHIPS.map((c) => (
                <button key={c} type="button" onClick={() => setStake(String(c))} className={`press tnum h-9 flex-1 rounded-xl text-[0.875rem] font-medium ${m === c ? 'bg-white/16 text-ink' : 'bg-white/6 text-muted'}`}>
                  ${c}
                </button>
              ))}
              <button type="button" onClick={() => setStake(String(Math.floor(maxStake * 100) / 100))} className="press h-9 flex-1 rounded-xl bg-white/6 text-[0.875rem] font-medium text-muted">
                Max
              </button>
            </div>

            <div className="mt-5">
              <LeverageDial stops={snap.cfg.leverages} max={snap.cfg.maxLeverage} value={lev} onChange={setLeverage} />
            </div>

            <div className="t-caption tnum mt-4 flex justify-between px-1 text-muted">
              <span>A 0.05% move pays</span>
              <span>
                <span className="text-up">{signedUsd(up)}</span>
                <span className="mx-1.5 text-faint">or costs</span>
                <span className="text-down">{signedUsd(down)}</span>
              </span>
            </div>
          </div>

          {!snap.connected ? (
            <button type="button" onClick={actions.connect} className="press mt-3 h-[3.75rem] w-full rounded-[1.25rem] bg-ink text-[1.0625rem] font-semibold text-black">
              Connect wallet to play
            </button>
          ) : (
            <div className="mt-3 grid grid-cols-2 gap-2.5">
              <button type="button" disabled={!canTrade} onClick={() => go(false)} className="press flex h-[3.75rem] items-center justify-center gap-2 rounded-[1.25rem] bg-down text-[1.0625rem] font-semibold text-white">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                  <path d="M7 2v10m0 0L2.5 7.5M7 12l4.5-4.5" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Short
              </button>
              <button type="button" disabled={!canTrade} onClick={() => go(true)} className="press flex h-[3.75rem] items-center justify-center gap-2 rounded-[1.25rem] bg-up text-[1.0625rem] font-semibold text-black">
                <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden>
                  <path d="M7 12V2m0 0L2.5 6.5M7 2l4.5 4.5" stroke="currentColor" strokeWidth="2.2" fill="none" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
                Long
              </button>
            </div>
          )}
          <p className={`t-caption mt-2.5 min-h-[1.1rem] px-1 text-center ${error ? 'text-down' : 'text-muted'}`} role={error ? 'alert' : undefined}>
            {error ?? blocker ?? (snap.busy ? 'Settling at the price 250 ms after your tap…' : 'Settles at the price 250 ms after your tap.')}
          </p>

          {snap.rounds.length > 0 && (
            <div className="mt-6">
              <h2 className="t-label px-1 text-faint">Your rounds</h2>
              <ul className="card mt-2 divide-y divide-white/[0.07] px-4">
                {snap.rounds.slice(0, 6).map((x) => (
                  <li key={x.id} className="flex items-center justify-between py-2.5">
                    <div>
                      <div className="text-[0.9375rem]">
                        {x.isLong ? 'Long' : 'Short'} {x.leverage}× <span className="text-muted">· ${usd(x.margin)}</span>
                      </div>
                      <div className="t-caption tnum text-faint">
                        {usd(x.entry, 3)} → {usd(x.exit, 3)}
                        {x.queued > 0 && ' · queued'}
                        {x.useQueue && ' · from queue'}
                      </div>
                    </div>
                    <div className={`tnum text-[0.9375rem] font-semibold ${x.pnl > 0 ? 'text-up' : x.pnl < 0 ? 'text-down' : 'text-muted'}`}>{signedUsd(x.pnl)}</div>
                  </li>
                ))}
              </ul>
            </div>
          )}

          <footer className="t-caption mt-8 space-y-2 px-1 text-faint">
            {snap.mode === 'demo' ? (
              <p>Demo mode: simulated prices and play money. Nothing here touches a blockchain.{canGoLive && onToggleMode && <> <button type="button" onClick={onToggleMode} className="underline underline-offset-2">Switch to live</button></>}</p>
            ) : (
              onToggleMode && <p><button type="button" onClick={onToggleMode} className="underline underline-offset-2">Try the demo with play money</button></p>
            )}
            <p>
              IBEX is an experimental, unaudited game. The curve favours the pool, you can lose your entire stake in a quarter of a second, and queued payouts may never be paid. Not investment advice. <Link href="/terms" className="underline underline-offset-2">Risks and terms</Link>
            </p>
          </footer>
        </section>
      </main>

      <Sheet open={sheet === 'wallet'} onClose={() => setSheet(null)} title="Wallet">
        <WalletSheet game={game} />
      </Sheet>
      <Sheet open={sheet === 'queue'} onClose={() => setSheet(null)} title="Payout queue">
        <QueueSheet game={game} />
      </Sheet>
      <Sheet open={sheet === 'rewards'} onClose={() => setSheet(null)} title="Loss rewards">
        <RewardsSheet game={game} />
      </Sheet>
    </div>
  );
}
