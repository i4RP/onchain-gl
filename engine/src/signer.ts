import { SETTLEMENT_TYPES, type Settlement, type vaultDomain } from '@ibex/shared';
import type { Address, Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';

export type VaultDomain = ReturnType<typeof vaultDomain>;

/**
 * The only component that touches the settlement key. Keep this boundary narrow:
 * a Nitro Enclave / KMS implementation only has to provide these two members.
 */
export interface Signer {
  readonly address: Address;
  signSettlement(domain: VaultDomain, s: Settlement): Promise<Hex>;
}

/** In-process key (dev / small deployments). ECDSA is RFC 6979, so signatures are deterministic. */
export class LocalKeySigner implements Signer {
  private readonly account;
  readonly address: Address;
  constructor(privateKey: Hex) {
    this.account = privateKeyToAccount(privateKey);
    this.address = this.account.address;
  }
  signSettlement(domain: VaultDomain, s: Settlement): Promise<Hex> {
    return this.account.signTypedData({ domain, types: SETTLEMENT_TYPES, primaryType: 'Settlement', message: s });
  }
}
