import { hashTypedData, type Address, type Hex } from 'viem';

export const EIP712_NAME = 'IBEX PayoutVault';
export const EIP712_VERSION = '1';

export interface Order {
  user: Address;
  isLong: boolean;
  leverage: number;
  /** USDC base units. */
  margin: bigint;
  /** Stake comes from the user's unpaid queue balance instead of free balance. */
  useQueue: boolean;
  nonce: bigint;
  /** Unix seconds after which the order can no longer settle on-chain. */
  deadline: bigint;
}

export interface Settlement {
  orderHash: Hex;
  /** P0, 8dp. */
  entryPrice: bigint;
  /** P1, 8dp. */
  exitPrice: bigint;
  /** t_order, unix ms. */
  orderTime: bigint;
  /** t_settle = t_order + 250ms, unix ms. */
  settleTime: bigint;
}

export const ORDER_TYPES = {
  Order: [
    { name: 'user', type: 'address' },
    { name: 'isLong', type: 'bool' },
    { name: 'leverage', type: 'uint32' },
    { name: 'margin', type: 'uint128' },
    { name: 'useQueue', type: 'bool' },
    { name: 'nonce', type: 'uint64' },
    { name: 'deadline', type: 'uint64' },
  ],
} as const;

export const SETTLEMENT_TYPES = {
  Settlement: [
    { name: 'orderHash', type: 'bytes32' },
    { name: 'entryPrice', type: 'uint64' },
    { name: 'exitPrice', type: 'uint64' },
    { name: 'orderTime', type: 'uint64' },
    { name: 'settleTime', type: 'uint64' },
  ],
} as const;

export function vaultDomain(chainId: number, verifyingContract: Address) {
  return { name: EIP712_NAME, version: EIP712_VERSION, chainId, verifyingContract } as const;
}

/** EIP-712 digest of an order. Equals `PayoutVault.hashOrder(order)`. */
export function hashOrder(chainId: number, vault: Address, order: Order): Hex {
  return hashTypedData({
    domain: vaultDomain(chainId, vault),
    types: ORDER_TYPES,
    primaryType: 'Order',
    message: order,
  });
}

/** EIP-712 digest of a settlement. Equals `PayoutVault.hashSettlement(s)`. */
export function hashSettlement(chainId: number, vault: Address, s: Settlement): Hex {
  return hashTypedData({
    domain: vaultDomain(chainId, vault),
    types: SETTLEMENT_TYPES,
    primaryType: 'Settlement',
    message: s,
  });
}
