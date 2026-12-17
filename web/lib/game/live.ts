'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { formatUnits, parseUnits, type Address, type Hex } from 'viem';
import { generatePrivateKey, privateKeyToAccount } from 'viem/accounts';
import {
  useAccount,
  useConnect,
  useDisconnect,
  usePublicClient,
  useReadContracts,
  useSignTypedData,
  useSwitchChain,
  useWriteContract,
} from 'wagmi';
import {
  LEVERAGES,
  ORDER_TYPES,
  erc20Abi,
  rewardTokenAbi,
  vaultAbi,
  vaultDomain,
  priceToNumber,
  type EngineStatus,
  type OrderRequest,
  type OrderResponse,
} from '@ibex/shared';
import { CHAIN_ID, ENGINE_URL, TOKEN_ADDRESS, USDC_ADDRESS, VAULT_ADDRESS } from '../config';
import { PriceStore, type Game, type GameSnapshot, type Round } from './types';

const ZERO = '0x0000000000000000000000000000000000000000' as Address;
const SESSION_TTL = 7 * 24 * 3600;
const u = (v: unknown) => Number(formatUnits((v as bigint | undefined) ?? 0n, 6));
const t18 = (v: unknown) => Number(formatUnits((v as bigint | undefined) ?? 0n, 18));

function sessionStorageKey(user: string) {
  return `ibex.session.${CHAIN_ID}.${VAULT_ADDRESS}.${user.toLowerCase()}`;
}
function loadSessionKey(user: string): Hex | null {
  try {
    return (localStorage.getItem(sessionStorageKey(user)) as Hex | null) ?? null;
  } catch {
    return null;
  }
}

/** Live mode: engine SSE for price/state, wagmi for the vault, EIP-712 orders. */
export function useLiveGame(): Game {
  const vault = VAULT_ADDRESS!;
  const usdc = USDC_ADDRESS!;
  const token = TOKEN_ADDRESS!;
  const prices = useMemo(() => new PriceStore(), []);
  const { address, isConnected, chainId } = useAccount();
  const { connect, connectors } = useConnect();
  const { disconnect } = useDisconnect();
  const { switchChainAsync } = useSwitchChain();
  const { writeContractAsync } = useWriteContract();
  const { signTypedDataAsync } = useSignTypedData();
  const client = usePublicClient({ chainId: CHAIN_ID });

  const [status, setStatus] = useState<EngineStatus | null>(null);
  const [online, setOnline] = useState(false);
  const [rounds, setRounds] = useState<Round[]>([]);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [sessionAddr, setSessionAddr] = useState<Address | null>(null);

  // Engine stream. If it drops we fail closed in the UI as well.
  useEffect(() => {
    const es = new EventSource(`${ENGINE_URL}/stream`);
    es.addEventListener('price', (e) => {
      const d = JSON.parse((e as MessageEvent).data) as { ts: number; price: string };
      prices.push({ ts: d.ts, price: priceToNumber(BigInt(d.price)) });
    });
    es.addEventListener('status', (e) => {
      setStatus(JSON.parse((e as MessageEvent).data) as EngineStatus);
      setOnline(true);
    });
    es.onerror = () => setOnline(false);
    return () => es.close();
  }, [prices]);

  useEffect(() => {
    if (!address) return setSessionAddr(null);
    const k = loadSessionKey(address);
    setSessionAddr(k ? privateKeyToAccount(k).address : null);
  }, [address]);

  const who = address ?? ZERO;
  const v = { address: vault, abi: vaultAbi, chainId: CHAIN_ID } as const;
  const tk = { address: token, abi: rewardTokenAbi, chainId: CHAIN_ID } as const;
  const { data, refetch } = useReadContracts({
    allowFailure: true,
    query: { refetchInterval: 3000 },
    contracts: [
      { ...v, functionName: 'claimableBalance', args: [who] }, // 0
      { ...v, functionName: 'queuedOf', args: [who] }, // 1
      { ...v, functionName: 'pendingWithdrawal', args: [who] }, // 2
      { ...v, functionName: 'poolBalance' }, // 3
      { ...v, functionName: 'totalQueued' }, // 4
      { ...v, functionName: 'queueHead' }, // 5
      { ...v, functionName: 'queueLength' }, // 6
      { ...v, functionName: 'marginCap' }, // 7
      { ...v, functionName: 'buybackable' }, // 8
      { ...v, functionName: 'totalBuybackUsdc' }, // 9
      { ...v, functionName: 'houseEdgeWad' }, // 10
      { ...v, functionName: 'maxProfitMult' }, // 11
      { ...v, functionName: 'maxLeverage' }, // 12
      { ...v, functionName: 'rewardPerUsdc' }, // 13
      { ...v, functionName: 'withdrawDelay' }, // 14
      { ...v, functionName: 'positionsSettled' }, // 15
      { ...v, functionName: 'sessionKeyExpiry', args: [who, sessionAddr ?? ZERO] }, // 16
      { address: usdc, abi: erc20Abi, chainId: CHAIN_ID, functionName: 'balanceOf', args: [who] }, // 17
      { ...tk, functionName: 'balanceOf', args: [who] }, // 18
      { ...tk, functionName: 'lockedOf', args: [who] }, // 19
      { ...tk, functionName: 'releasable', args: [who] }, // 20
      { ...tk, functionName: 'totalSupply' }, // 21
      { ...tk, functionName: 'cap' }, // 22
      { ...tk, functionName: 'totalBurned' }, // 23
      { ...tk, functionName: 'symbol' }, // 24
    ],
  });
  const r = (i: number) => data?.[i]?.result;

  const ensureChain = useCallback(async () => {
    if (chainId !== CHAIN_ID) await switchChainAsync({ chainId: CHAIN_ID });
  }, [chainId, switchChainAsync]);

  const send = useCallback(
    async (req: Parameters<typeof writeContractAsync>[0]) => {
      await ensureChain();
      const hash = await writeContractAsync(req);
      await client!.waitForTransactionReceipt({ hash });
      await refetch();
    },
    [client, ensureChain, refetch, writeContractAsync],
  );

  const oneTap = Boolean(sessionAddr) && Number((r(16) as bigint | undefined) ?? 0n) > Date.now() / 1000 + 60;

  const place = useCallback(
    async (isLong: boolean, leverage: number, margin: number, useQueue: boolean): Promise<Round> => {
      if (!address) throw new Error('Connect a wallet first');
      if (busyRef.current) throw new Error('A round is already settling');
      busyRef.current = true;
      setBusy(true);
      try {
        const order = {
          user: address,
          isLong,
          leverage,
          margin: parseUnits(margin.toFixed(6), 6),
          useQueue,
          nonce: BigInt(Date.now()) * 1000n + BigInt(Math.floor(Math.random() * 1000)),
          deadline: BigInt(Math.floor(Date.now() / 1000) + 90),
        };
        const typed = {
          domain: vaultDomain(CHAIN_ID, vault),
          types: ORDER_TYPES,
          primaryType: 'Order',
          message: order,
        } as const;
        const sk = oneTap ? loadSessionKey(address) : null;
        const signature = sk ? await privateKeyToAccount(sk).signTypedData(typed) : await signTypedDataAsync(typed);
        const body: OrderRequest = {
          order: { ...order, margin: order.margin.toString(), nonce: order.nonce.toString(), deadline: order.deadline.toString() },
          signature,
        };
        const res = await fetch(`${ENGINE_URL}/order`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        });
        const out = (await res.json()) as OrderResponse;
        if (!out.ok) throw new Error(out.error);
        const profit = u(BigInt(out.profit));
        const loss = u(BigInt(out.loss));
        const poolNow = u(r(3));
        const queueBusy = u(r(4)) > 0;
        const paidNow = queueBusy ? 0 : Math.min(profit, poolNow);
        const round: Round = {
          id: out.orderHash,
          ts: out.orderTime,
          settleTs: out.settleTime,
          isLong,
          leverage,
          margin,
          useQueue,
          entry: priceToNumber(BigInt(out.entryPrice)),
          exit: priceToNumber(BigInt(out.exitPrice)),
          pnl: profit - loss,
          paidNow,
          queued: profit - paidNow,
          reward: loss * t18(r(13)),
          txHash: out.txHash,
        };
        setRounds((rs) => [round, ...rs].slice(0, 30));
        void refetch();
        setTimeout(() => void refetch(), 2500);
        return round;
      } finally {
        busyRef.current = false;
        setBusy(false);
      }
    },
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [address, oneTap, vault, signTypedDataAsync, refetch, data],
  );

  const actions = useMemo(
    () => ({
      place,
      async deposit(amount: number) {
        if (!address) throw new Error('Connect a wallet first');
        const a = parseUnits(amount.toFixed(6), 6);
        await ensureChain();
        const allowance = await client!.readContract({ address: usdc, abi: erc20Abi, functionName: 'allowance', args: [address, vault] });
        if (allowance < a) await send({ address: usdc, abi: erc20Abi, functionName: 'approve', args: [vault, a], chainId: CHAIN_ID });
        await send({ ...v, functionName: 'deposit', args: [a] });
      },
      async withdraw(amount: number) {
        const a = parseUnits(amount.toFixed(6), 6);
        const delay = Number((r(14) as bigint | undefined) ?? 0n);
        await send({ ...v, functionName: delay === 0 ? 'withdraw' : 'requestWithdraw', args: [a] });
      },
      async completeWithdraw() {
        await send({ ...v, functionName: 'completeWithdraw' });
      },
      async cancelWithdraw() {
        await send({ ...v, functionName: 'cancelWithdraw' });
      },
      async enableOneTap() {
        if (!address) throw new Error('Connect a wallet first');
        const key = generatePrivateKey();
        const acct = privateKeyToAccount(key);
        const expiry = BigInt(Math.floor(Date.now() / 1000) + SESSION_TTL);
        await send({ ...v, functionName: 'setSessionKey', args: [acct.address, expiry] });
        localStorage.setItem(sessionStorageKey(address), key);
        setSessionAddr(acct.address);
        await refetch();
      },
      connect() {
        const hasWallet = typeof window !== 'undefined' && 'ethereum' in window;
        const c = (hasWallet ? connectors.find((x) => x.type === 'injected') : connectors.find((x) => x.type === 'mock')) ?? connectors.find((x) => x.type === 'coinbaseWallet') ?? connectors[0];
        if (c) connect({ connector: c, chainId: CHAIN_ID });
      },
      disconnect() {
        disconnect();
      },
      async faucet() {
        if (!address) throw new Error('Connect a wallet first');
        await send({ address: usdc, abi: erc20Abi, functionName: 'mint', args: [address, parseUnits('1000', 6)], chainId: CHAIN_ID });
      },
      async releaseRewards() {
        if (!address) return;
        await send({ ...tk, functionName: 'release', args: [address] });
      },
      async processQueue() {
        await send({ ...v, functionName: 'processQueue', args: [20n] });
      },
    }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [place, address, client, send, connectors, connect, disconnect, refetch, data],
  );

  const pw = r(2) as readonly [bigint, bigint] | undefined;
  const engineOk = online && status !== null;
  const snap: GameSnapshot = {
    mode: 'live',
    connected: isConnected,
    address,
    wrongChain: isConnected && chainId !== CHAIN_ID,
    // No engine connection means no orders: fail closed.
    state: engineOk ? status!.state : 'HALTED',
    reasons: engineOk ? status!.reasons : [],
    marketOpen: status?.marketOpen ?? false,
    balance: u(r(0)),
    queued: u(r(1)),
    ahead: null,
    pendingWithdrawal: pw && pw[0] > 0n ? { amount: u(pw[0]), readyAt: Number(pw[1]) * 1000 } : null,
    walletUsdc: u(r(17)),
    pool: u(r(3)),
    totalQueued: u(r(4)),
    queueEntries: Math.max(0, Number((r(6) as bigint | undefined) ?? 0n) - Number((r(5) as bigint | undefined) ?? 0n)),
    marginCap: u(r(7)),
    reward: {
      balance: t18(r(18)),
      locked: t18(r(19)),
      releasable: t18(r(20)),
      supply: t18(r(21)),
      cap: t18(r(22)),
      burned: t18(r(23)),
    },
    buybackable: u(r(8)),
    totalBuybackUsdc: u(r(9)),
    positions: Number((r(15) as bigint | undefined) ?? 0n),
    cfg: {
      leverages: [...LEVERAGES],
      maxLeverage: Number((r(12) as number | undefined) ?? 100),
      houseEdge: r(10) !== undefined ? t18(r(10)) : 0.2,
      maxProfitMult: Number((r(11) as bigint | undefined) ?? 5n),
      rewardPerUsd: r(13) !== undefined ? t18(r(13)) : 0.1,
      withdrawDelaySec: Number((r(14) as bigint | undefined) ?? 0n),
      symbol: (r(24) as string | undefined) ?? 'IBEXP',
    },
    rounds,
    busy,
    oneTap,
  };

  return { snap, prices, actions };
}
