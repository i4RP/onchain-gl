import { vaultAbi, ORDER_TYPES, vaultDomain, type Order, type Settlement } from '@ibex/shared';
import { createPublicClient, createWalletClient, defineChain, http, type Address, type Hex } from 'viem';
import { nonceManager, privateKeyToAccount } from 'viem/accounts';

export interface AccountState {
  paused: boolean;
  marginCap: bigint;
  claimable: bigint;
  pendingWithdrawal: bigint;
  queued: bigint;
  totalQueued: bigint;
  maxQueuedLiability: bigint;
  orderUsed: boolean;
}

export interface RiskParams {
  houseEdgeWad: bigint;
  maxProfitMult: bigint;
  maxLeverage: number;
}

/** Read-only view of the vault used for pre-trade checks. */
export interface ChainReader {
  accountState(user: Address, orderHash: Hex): Promise<AccountState>;
  sessionKeyExpiry(user: Address, key: Address): Promise<bigint>;
  /** ERC-1271 / smart-account fallback. */
  verifyOrderSignature(order: Order, signature: Hex): Promise<boolean>;
  riskParams(): Promise<RiskParams>;
}

/** Submits signed settlements on-chain. */
export interface Relayer {
  settle(order: Order, userSig: Hex, s: Settlement, engineSig: Hex): Promise<Hex>;
}

function chainOf(chainId: number, rpcUrl: string) {
  return defineChain({
    id: chainId,
    name: `chain-${chainId}`,
    nativeCurrency: { name: 'Ether', symbol: 'ETH', decimals: 18 },
    rpcUrls: { default: { http: [rpcUrl] } },
  });
}

export class ViemChainReader implements ChainReader {
  private readonly client;
  constructor(private readonly chainId: number, rpcUrl: string, private readonly vault: Address) {
    this.client = createPublicClient({ chain: chainOf(chainId, rpcUrl), transport: http(rpcUrl) });
  }

  private read<T>(functionName: string, args: readonly unknown[] = []): Promise<T> {
    return this.client.readContract({ address: this.vault, abi: vaultAbi, functionName, args } as never) as Promise<T>;
  }

  async accountState(user: Address, orderHash: Hex): Promise<AccountState> {
    const [paused, marginCap, claimable, pw, queued, totalQueued, maxQueuedLiability, orderUsed] = await Promise.all([
      this.read<boolean>('paused'),
      this.read<bigint>('marginCap'),
      this.read<bigint>('claimableBalance', [user]),
      this.read<readonly [bigint, bigint]>('pendingWithdrawal', [user]),
      this.read<bigint>('queuedOf', [user]),
      this.read<bigint>('totalQueued'),
      this.read<bigint>('maxQueuedLiability'),
      this.read<boolean>('usedOrder', [orderHash]),
    ]);
    return { paused, marginCap, claimable, pendingWithdrawal: pw[0], queued, totalQueued, maxQueuedLiability, orderUsed };
  }

  sessionKeyExpiry(user: Address, key: Address) {
    return this.read<bigint>('sessionKeyExpiry', [user, key]).then((x) => BigInt(x));
  }

  verifyOrderSignature(order: Order, signature: Hex) {
    return this.client.verifyTypedData({
      address: order.user,
      domain: vaultDomain(this.chainId, this.vault),
      types: ORDER_TYPES,
      primaryType: 'Order',
      message: { ...order },
      signature,
    });
  }

  async riskParams(): Promise<RiskParams> {
    const [houseEdgeWad, maxProfitMult, maxLeverage] = await Promise.all([
      this.read<bigint>('houseEdgeWad'),
      this.read<bigint>('maxProfitMult'),
      this.read<number>('maxLeverage'),
    ]);
    return { houseEdgeWad, maxProfitMult, maxLeverage: Number(maxLeverage) };
  }
}

/** Sends settlePosition one at a time so nonces never race. */
export class ViemRelayer implements Relayer {
  private readonly wallet;
  private tail: Promise<unknown> = Promise.resolve();
  readonly address: Address;

  constructor(chainId: number, rpcUrl: string, private readonly vault: Address, relayerKey: Hex) {
    const account = privateKeyToAccount(relayerKey, { nonceManager });
    this.address = account.address;
    this.wallet = createWalletClient({ account, chain: chainOf(chainId, rpcUrl), transport: http(rpcUrl) });
  }

  settle(order: Order, userSig: Hex, s: Settlement, engineSig: Hex): Promise<Hex> {
    const run = () =>
      this.wallet.writeContract({
        address: this.vault,
        abi: vaultAbi,
        functionName: 'settlePosition',
        args: [order, userSig, s, engineSig],
      });
    const p = this.tail.then(run, run);
    this.tail = p.catch(() => undefined);
    return p;
  }
}
