'use client';

import { useEffect, useState, type ReactNode } from 'react';
import { IS_TESTNET } from '@/lib/config';
import { compact, shortAddr, tokens, usd } from '@/lib/format';
import type { Game } from '@/lib/game/types';

function Row({ label, value, hint }: { label: string; value: ReactNode; hint?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <div>
        <div className="text-[0.9375rem]">{label}</div>
        {hint && <div className="t-caption mt-0.5 text-faint">{hint}</div>}
      </div>
      <div className="tnum shrink-0 text-[0.9375rem] font-medium">{value}</div>
    </div>
  );
}

function Group({ children }: { children: ReactNode }) {
  return <div className="card divide-y divide-white/[0.07] px-4">{children}</div>;
}

/** Runs an async action with inline status: progress, then error text next to the control. */
export function useAction() {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => {
    setPending(true);
    setError(null);
    try {
      await fn();
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      setError(msg.split('\n')[0]!.slice(0, 140));
    } finally {
      setPending(false);
    }
  };
  return { pending, error, run };
}

function Primary({ children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...p} className="press h-[3.25rem] w-full rounded-2xl bg-ink text-[1.0625rem] font-semibold text-black">
      {children}
    </button>
  );
}
function Secondary({ children, ...p }: React.ButtonHTMLAttributes<HTMLButtonElement>) {
  return (
    <button type="button" {...p} className="press h-11 rounded-xl bg-white/10 px-4 text-[0.9375rem] font-medium">
      {children}
    </button>
  );
}

export function WalletSheet({ game }: { game: Game }) {
  const { snap, actions } = game;
  const [tab, setTab] = useState<'deposit' | 'withdraw'>('deposit');
  const [amount, setAmount] = useState('');
  const act = useAction();
  const n = Number(amount);
  const max = tab === 'deposit' ? snap.walletUsdc : snap.balance;
  const valid = n > 0 && n <= max + 1e-9;
  const pw = snap.pendingWithdrawal;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!pw) return;
    const t = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(t);
  }, [pw]);
  const wait = pw ? Math.max(0, Math.ceil((pw.readyAt - now) / 1000)) : 0;

  if (!snap.connected) {
    return (
      <div className="space-y-4 pb-2">
        <p className="text-[0.9375rem] text-muted">Connect a wallet to deposit USDC and play. Your funds stay in the vault contract until you withdraw them.</p>
        <Primary onClick={actions.connect}>Connect wallet</Primary>
      </div>
    );
  }

  return (
    <div className="space-y-4 pb-2">
      <Group>
        <Row label="In the game" value={`$${usd(snap.balance)}`} hint="Free balance. Withdraw any time." />
        <Row label="In your wallet" value={`$${usd(snap.walletUsdc)}`} hint={snap.mode === 'demo' ? 'Demo USDC' : `USDC · ${shortAddr(snap.address)}`} />
      </Group>

      {pw && (
        <Group>
          <Row label="Withdrawal pending" value={`$${usd(pw.amount)}`} hint={wait > 0 ? `Ready in ${wait}s` : 'Ready to collect'} />
          <div className="flex gap-2 py-3">
            <Secondary disabled={wait > 0 || act.pending} onClick={() => act.run(actions.completeWithdraw)}>
              Collect
            </Secondary>
            <Secondary disabled={act.pending} onClick={() => act.run(actions.cancelWithdraw)}>
              Cancel
            </Secondary>
          </div>
        </Group>
      )}

      <div className="grid grid-cols-2 gap-1 rounded-2xl bg-fill p-1" role="tablist">
        {(['deposit', 'withdraw'] as const).map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tab === t}
            onClick={() => {
              setTab(t);
              setAmount('');
            }}
            className={`press h-10 rounded-xl text-[0.9375rem] font-medium capitalize ${tab === t ? 'bg-white/14 text-ink' : 'text-muted'}`}
          >
            {t}
          </button>
        ))}
      </div>

      <label className="card flex h-16 items-center gap-2 px-4">
        <span className="text-[1.5rem] font-semibold text-faint">$</span>
        <input
          inputMode="decimal"
          type="number"
          min="0"
          placeholder="0"
          value={amount}
          onChange={(e) => setAmount(e.target.value)}
          aria-label={`Amount to ${tab}`}
          className="tnum w-full bg-transparent text-[1.5rem] font-semibold tracking-[-0.02em] outline-none placeholder:text-faint"
        />
        <button type="button" className="press t-label rounded-lg bg-white/10 px-2.5 py-1.5 text-muted" onClick={() => setAmount(String(Math.floor(max * 100) / 100))}>
          Max
        </button>
      </label>
      {amount !== '' && !valid && <p className="t-caption text-down">{n > max ? `You have $${usd(max)} available.` : 'Enter an amount.'}</p>}

      <Primary disabled={!valid || act.pending} onClick={() => act.run(async () => { await (tab === 'deposit' ? actions.deposit(n) : actions.withdraw(n)); setAmount(''); })}>
        {act.pending ? 'Confirming…' : tab === 'deposit' ? 'Deposit USDC' : snap.cfg.withdrawDelaySec > 0 ? 'Request withdrawal' : 'Withdraw USDC'}
      </Primary>
      {tab === 'withdraw' && snap.cfg.withdrawDelaySec > 0 && (
        <p className="t-caption text-faint">Withdrawals take {snap.cfg.withdrawDelaySec}s to clear, so an order already in flight always settles.</p>
      )}
      {act.error && <p className="t-caption text-down" role="alert">{act.error}</p>}

      <div className="flex flex-wrap gap-2">
        {(snap.mode === 'demo' || IS_TESTNET) && (
          <Secondary disabled={act.pending} onClick={() => act.run(actions.faucet)}>
            Get 1,000 test USDC
          </Secondary>
        )}
        {snap.mode === 'live' && !snap.oneTap && (
          <Secondary disabled={act.pending} onClick={() => act.run(actions.enableOneTap)}>
            Enable one-tap trading
          </Secondary>
        )}
        {snap.mode === 'live' && (
          <Secondary onClick={actions.disconnect}>Disconnect</Secondary>
        )}
      </div>
      {snap.mode === 'live' && (
        <p className="t-caption text-faint">
          {snap.oneTap
            ? 'One-tap is on: orders are signed by a key stored in this browser, valid for 7 days. It can place orders but can never withdraw.'
            : 'One-tap registers a key stored in this browser so each order needs no wallet popup. It can place orders but can never withdraw.'}
        </p>
      )}
    </div>
  );
}

export function QueueSheet({ game }: { game: Game }) {
  const { snap, actions } = game;
  const act = useAction();
  return (
    <div className="space-y-4 pb-2">
      <p className="text-[0.9375rem] text-muted">
        Winnings are paid from what other players lose. When the pool is short, your payout waits in a first-in, first-out line and is paid as losses arrive.
      </p>
      <Group>
        <Row label="Your queued payout" value={`$${usd(snap.queued)}`} hint={snap.ahead !== null && snap.queued > 0 ? `$${usd(snap.ahead)} ahead of you` : undefined} />
        <Row label="Pool" value={`$${usd(snap.pool)}`} hint="Pays winners instantly while it lasts" />
        <Row label="Total waiting" value={`$${usd(snap.totalQueued)}`} hint={`${snap.queueEntries} ${snap.queueEntries === 1 ? 'payout' : 'payouts'} in line`} />
        <Row label="Stake limit right now" value={`$${usd(snap.marginCap)}`} hint="Grows with the pool" />
      </Group>
      <p className="t-caption text-faint">
        Queued payouts are not guaranteed: they are paid only if future losses fund them. You can stake a queued payout on a new round instead of waiting — switch the stake source to Queue on the game screen.
      </p>
      {snap.pool > 0 && snap.totalQueued > 0 && (
        <Secondary disabled={act.pending} onClick={() => act.run(actions.processQueue)}>
          {act.pending ? 'Processing…' : 'Process queue'}
        </Secondary>
      )}
      {act.error && <p className="t-caption text-down" role="alert">{act.error}</p>}
    </div>
  );
}

export function RewardsSheet({ game }: { game: Game }) {
  const { snap, actions } = game;
  const act = useAction();
  const sym = snap.cfg.symbol;
  return (
    <div className="space-y-4 pb-2">
      <p className="text-[0.9375rem] text-muted">
        Every ${compact(1 / snap.cfg.rewardPerUsd)} you lose mints 1 {sym}. Surplus in the pool can buy {sym} back from the market and burn it.
      </p>
      <Group>
        <Row label={`Your ${sym}`} value={tokens(snap.reward.balance)} />
        {(snap.reward.locked > 0 || snap.reward.releasable > 0) && (
          <Row label="Vesting" value={tokens(snap.reward.locked)} hint={`${tokens(snap.reward.releasable)} ready to release`} />
        )}
        <Row label="Minted so far" value={tokens(snap.reward.supply)} hint={`Cap ${compact(snap.reward.cap)}`} />
        <Row label="Burned" value={tokens(snap.reward.burned)} />
      </Group>
      <Group>
        <Row label="Available for buyback" value={`$${usd(snap.buybackable)}`} hint="Pool above the safety reserve, with an empty queue" />
        <Row label="Spent on buybacks" value={`$${usd(snap.totalBuybackUsdc)}`} />
      </Group>
      {snap.reward.releasable > 0 && (
        <Secondary disabled={act.pending} onClick={() => act.run(actions.releaseRewards)}>
          {act.pending ? 'Releasing…' : `Release ${tokens(snap.reward.releasable)} ${sym}`}
        </Secondary>
      )}
      {act.error && <p className="t-caption text-down" role="alert">{act.error}</p>}
      <p className="t-caption text-faint">{sym} has no promised value. It is not an investment and may be worth nothing.</p>
    </div>
  );
}
