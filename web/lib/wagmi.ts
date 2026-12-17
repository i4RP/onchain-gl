import { createConfig, http } from 'wagmi';
import { arbitrum, base, baseSepolia, foundry, type Chain } from 'wagmi/chains';
import { coinbaseWallet, injected } from 'wagmi/connectors';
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
  connectors: [injected(), coinbaseWallet({ appName: 'ONCHAIN' })],
  transports: { [chain.id]: http(RPC_URL) },
  ssr: true,
});
