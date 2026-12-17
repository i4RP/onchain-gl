import { Aggregator } from './aggregator';
import { AuditLog, FileSink } from './auditLog';
import { ViemChainReader, ViemRelayer } from './chain';
import { SystemClock } from './clock';
import { loadConfig, loadDotEnv } from './config';
import { AlpacaFeed } from './feeds/alpaca';
import { PolygonFeed } from './feeds/polygon';
import { PythHermesFeed } from './feeds/pyth';
import { SimulatedMarket } from './feeds/simulated';
import type { PriceFeedProvider } from './feeds/types';
import { createEngineServer } from './server';
import { SettlementEngine } from './settlement';
import { LocalKeySigner } from './signer';

async function main() {
  loadDotEnv();
  const cfg = loadConfig();
  const clock = new SystemClock();
  const aggregator = new Aggregator({
    maxDeviationBps: cfg.maxDeviationBps,
    maxStalenessMs: cfg.maxStalenessMs,
    maxConfBps: cfg.maxConfBps,
    ignoreMarketHours: cfg.ignoreMarketHours,
  });

  let feedA: PriceFeedProvider, feedB: PriceFeedProvider;
  if (cfg.feedA === 'sim') {
    const sim = new SimulatedMarket(clock, { seed: Date.now() % 2 ** 31 });
    feedA = sim.feedA;
    feedB = sim.feedB;
  } else {
    feedA = cfg.feedA === 'alpaca'
      ? new AlpacaFeed(clock, cfg.alpacaKey, cfg.alpacaSecret, cfg.alpacaFeed)
      : new PolygonFeed(clock, cfg.polygonKey);
    feedB = new PythHermesFeed(clock, cfg.hermesUrl);
  }

  const zeroVault = /^0x0+$/.test(cfg.vault);
  const chain = cfg.rpcUrl && !zeroVault ? new ViemChainReader(cfg.chainId, cfg.rpcUrl, cfg.vault) : undefined;
  const relayer = cfg.rpcUrl && !zeroVault && cfg.relayerKey ? new ViemRelayer(cfg.chainId, cfg.rpcUrl, cfg.vault, cfg.relayerKey) : undefined;

  const engine = new SettlementEngine({
    clock,
    aggregator,
    signer: new LocalKeySigner(cfg.signerKey),
    audit: new AuditLog(new FileSink(cfg.logDir)),
    chainId: cfg.chainId,
    vault: cfg.vault,
    chain,
    relayer,
    settleDelayMs: cfg.settleDelayMs,
    freshTickMode: cfg.freshTickMode,
  });
  if (chain) {
    await engine.refreshRisk().catch((e: Error) => {
      if (cfg.production) throw e;
      console.error('[engine] could not read risk params, using defaults:', e.message.split('\n')[0]);
    });
    setInterval(() => void engine.refreshRisk().catch(() => undefined), 60_000).unref();
  }

  await aggregator.attach(feedA, feedB);
  const server = createEngineServer({
    clock, aggregator, engine, chainId: cfg.chainId, vault: cfg.vault, corsOrigin: cfg.corsOrigin, trustProxy: cfg.trustProxy,
  });
  server.listen(cfg.port, () => {
    console.log(
      `[engine] :${cfg.port} chain=${cfg.chainId} vault=${cfg.vault} signer=${engine.signerAddress} ` +
      `feeds=${feedA.name}+${feedB.name} mode=${relayer ? 'relay' : chain ? 'sign+precheck' : 'sign-only'}` +
      (cfg.ignoreMarketHours ? ' (market hours ignored)' : ''),
    );
  });

  const stop = () => { feedA.stop(); feedB.stop(); server.shutdown(); process.exit(0); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
}

main().catch((e: Error) => {
  console.error('[engine] refusing to start:', e.message);
  process.exit(1);
});
