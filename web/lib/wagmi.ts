import { createConfig, http } from 'wagmi';
import { arbitrum, base, baseSepolia, foundry, type Chain } from 'wagmi/chains';
import { coinbaseWallet, injected, mock } from 'wagmi/connectors';
import { CHAIN_ID, RPC_URL } from './config';

const CHAINS: Record<number, Chain> = {
  [base.id]: base,
  [baseSepolia.id]: baseSepolia,
  [arbitrum.id]: arbitrum,
  [foundry.id]: foundry,
};

export const chain: Chain = CHAINS[CHAIN_ID] ?? baseSepolia;

export const wagmiConfig = createConfig({
  chains: [chain],
  connectors: [
    injected(),
    coinbaseWallet({ appName: 'ONCHAIN' }),
    // Local anvil only: an unlocked dev account so the full flow works without a wallet extension.
    ...(chain.id === foundry.id ? [mock({ accounts: ['0x90F79bf6EB2c4f870365E785982E1f101E93b906'] })] : []),
  ],
  transports: { [chain.id]: http(RPC_URL) },
  ssr: true,
});
