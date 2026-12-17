import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DEFAULT_GUARD, SETTLE_DELAY_MS } from '@ibex/shared';
import { isAddress, isHex, type Address, type Hex } from 'viem';
import type { FreshTickMode } from './settlement';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');

/** Well-known anvil account #1 — local development only. */
const DEV_SIGNER_KEY = '0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d';

export interface Config {
  port: number;
  production: boolean;
  chainId: number;
  vault: Address;
  rpcUrl: string | null;
  signerKey: Hex;
  relayerKey: Hex | null;
  feedA: 'sim' | 'alpaca' | 'polygon';
  feedB: 'sim' | 'pyth';
  alpacaKey: string;
  alpacaSecret: string;
  alpacaFeed: 'iex' | 'sip';
  polygonKey: string;
  hermesUrl: string;
  maxDeviationBps: number;
  maxStalenessMs: number;
  maxConfBps: number;
  settleDelayMs: number;
  freshTickMode: FreshTickMode;
  ignoreMarketHours: boolean;
  logDir: string;
  corsOrigin: string;
  trustProxy: boolean;
}

function bool(v: string | undefined) { return v === '1' || v === 'true'; }
function num(v: string | undefined, d: number) {
  if (v === undefined || v === '') return d;
  const n = Number(v);
  if (!Number.isFinite(n) || n < 0) throw new Error(`invalid number: ${v}`);
  return n;
}
function oneOf<T extends string>(name: string, v: string | undefined, allowed: readonly T[], d: T): T {
  const x = (v ?? d) as T;
  if (!allowed.includes(x)) throw new Error(`${name} must be one of ${allowed.join('|')}`);
  return x;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env, root = ROOT): Config {
  const production = env.NODE_ENV === 'production';
  const chainId = num(env.CHAIN_ID, 31337);

  let vault = env.VAULT_ADDRESS;
  if (!vault) {
    const f = join(root, 'deployments', `${chainId}.json`);
    const local = join(root, 'deployments', 'local.json');
    const path = existsSync(f) ? f : chainId === 31337 && existsSync(local) ? local : null;
    if (path) vault = (JSON.parse(readFileSync(path, 'utf8')) as { vault?: string }).vault;
  }
  if (!vault || !isAddress(vault)) {
    if (production) throw new Error('VAULT_ADDRESS is required');
    vault = '0x0000000000000000000000000000000000000000'; // signing-only dev mode
  }

  const signerKey = env.ENGINE_SIGNER_KEY || (production ? '' : DEV_SIGNER_KEY);
  if (!isHex(signerKey) || signerKey.length !== 66) throw new Error('ENGINE_SIGNER_KEY must be a 32-byte hex key');
  const relayerKey = env.RELAYER_KEY || null;
  if (relayerKey && (!isHex(relayerKey) || relayerKey.length !== 66)) throw new Error('RELAYER_KEY must be a 32-byte hex key');

  const cfg: Config = {
    port: num(env.PORT, 8787),
    production,
    chainId,
    vault: vault as Address,
    rpcUrl: env.RPC_URL || null,
    signerKey,
    relayerKey: relayerKey as Hex | null,
    feedA: oneOf('FEED_A', env.FEED_A, ['sim', 'alpaca', 'polygon'] as const, 'sim'),
    feedB: oneOf('FEED_B', env.FEED_B, ['sim', 'pyth'] as const, 'sim'),
    alpacaKey: env.ALPACA_KEY ?? '',
    alpacaSecret: env.ALPACA_SECRET ?? '',
    alpacaFeed: oneOf('ALPACA_FEED', env.ALPACA_FEED, ['iex', 'sip'] as const, 'iex'),
    polygonKey: env.POLYGON_KEY ?? '',
    hermesUrl: env.HERMES_URL || 'https://hermes.pyth.network',
    maxDeviationBps: num(env.MAX_DEVIATION_BPS, DEFAULT_GUARD.maxDeviationBps),
    maxStalenessMs: num(env.MAX_STALENESS_MS, DEFAULT_GUARD.maxStalenessMs),
    maxConfBps: num(env.MAX_CONF_BPS, DEFAULT_GUARD.maxConfBps),
    settleDelayMs: num(env.SETTLE_DELAY_MS, SETTLE_DELAY_MS),
    freshTickMode: oneOf('FRESH_TICK_MODE', env.FRESH_TICK_MODE, ['both', 'any', 'none'] as const, 'any'),
    ignoreMarketHours: bool(env.IGNORE_MARKET_HOURS) || bool(env.SIM_IGNORE_MARKET_HOURS),
    logDir: env.LOG_DIR || join(root, 'logs'),
    corsOrigin: env.CORS_ORIGIN || '*',
    trustProxy: bool(env.TRUST_PROXY),
  };

  if (production) {
    // Fail closed: production may never run on synthetic prices or outside market hours.
    if (cfg.feedA === 'sim' || cfg.feedB === 'sim') throw new Error('simulated feeds are not allowed in production');
    if (cfg.ignoreMarketHours) throw new Error('IGNORE_MARKET_HOURS is not allowed in production');
    if (!cfg.rpcUrl) throw new Error('RPC_URL is required in production');
  }
  if (cfg.feedA === 'alpaca' && (!cfg.alpacaKey || !cfg.alpacaSecret)) throw new Error('ALPACA_KEY / ALPACA_SECRET required');
  if (cfg.feedA === 'polygon' && !cfg.polygonKey) throw new Error('POLYGON_KEY required');
  if ((cfg.feedA === 'sim') !== (cfg.feedB === 'sim')) throw new Error('FEED_A and FEED_B must both be sim or both be real');
  return cfg;
}

/** Load the repo-root .env when present (no dependency needed on Node >= 21). */
export function loadDotEnv(root = ROOT) {
  const p = join(root, '.env');
  if (existsSync(p)) process.loadEnvFile(p);
}
