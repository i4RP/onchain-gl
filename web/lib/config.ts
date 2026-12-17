import type { Address } from 'viem';

const env = (v: string | undefined) => (v && v.length > 0 ? v : undefined);

export const ENGINE_URL = env(process.env.NEXT_PUBLIC_ENGINE_URL)?.replace(/\/$/, '');
export const CHAIN_ID = Number(env(process.env.NEXT_PUBLIC_CHAIN_ID) ?? '84532');
export const VAULT_ADDRESS = env(process.env.NEXT_PUBLIC_VAULT_ADDRESS) as Address | undefined;
export const USDC_ADDRESS = env(process.env.NEXT_PUBLIC_USDC_ADDRESS) as Address | undefined;
export const TOKEN_ADDRESS = env(process.env.NEXT_PUBLIC_TOKEN_ADDRESS) as Address | undefined;
export const RPC_URL = env(process.env.NEXT_PUBLIC_RPC_URL);

/** Live mode needs an engine and deployed contracts; otherwise the app runs the in-browser demo. */
export const LIVE_AVAILABLE = Boolean(ENGINE_URL && VAULT_ADDRESS && USDC_ADDRESS && TOKEN_ADDRESS);

/** Chains where the faucet button for the mock USDC is shown. */
export const IS_TESTNET = CHAIN_ID !== 8453 && CHAIN_ID !== 42161;

export const REPO_URL = env(process.env.NEXT_PUBLIC_REPO_URL) ?? 'https://github.com/i4RP/onchain-gl';
export const OPERATOR = 'BITCESSING LLC';
