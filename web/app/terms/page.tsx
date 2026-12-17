import type { Metadata } from 'next';
import Link from 'next/link';
import { OPERATOR, REPO_URL } from '@/lib/config';

export const metadata: Metadata = { title: 'Risks and terms' };

const SECTIONS: [string, string][] = [
  ['Not advice, not an offer', 'Nothing on this site is financial, investment, legal or tax advice, and nothing here is a solicitation or an offer to buy or sell any security, derivative or other financial product. IBEX is a game with a negative expected value for players.'],
  ['You can lose everything you stake', 'A round settles 250 ms after you place it, at up to 100× leverage. A single round can take your entire stake. The payout curve is deliberately asymmetric: losses are paid in full to the pool, winnings are reduced by a house-edge factor and capped.'],
  ['Payouts are not guaranteed', 'Winnings are paid only from what other players have lost. If the pool is short, your payout waits in a first-in, first-out queue. A queued payout is an unfunded claim: it is paid only if future losses fund it, and it may never be paid.'],
  ['Unaudited smart contracts', 'The contracts are open source and have not been audited. Bugs, exploits, chain outages, oracle or price-feed failures, and key compromise can cause partial or total loss of deposited funds.'],
  ['The price engine is trusted', 'Settlement prices are determined and signed by an off-chain engine run by the operator, using two independent feeds with fail-closed checks. You are trusting that engine to report prices honestly and to stay online.'],
  ['Reward tokens', 'Loss-reward tokens have no promised value, confer no rights, and are not an investment. Buybacks are discretionary and may never happen.'],
  ['Where you may not play', 'You are responsible for complying with the laws that apply to you. Do not use the live game if leveraged price games, gambling, or derivatives on equities are restricted where you live, or if you are a person to whom such products may not be offered. The demo mode uses play money only.'],
  ['No warranty', `The software is provided "as is" under the MIT licence, without warranty of any kind. To the fullest extent permitted by law, ${OPERATOR} is not liable for any loss arising from its use.`],
];

export default function Terms() {
  return (
    <div className="mx-auto min-h-dvh w-full max-w-[40rem] px-4 pb-16">
      <header className="flex h-14 items-center">
        <Link href="/" className="press text-[0.9375rem] font-medium text-muted">
          ‹ ONCHAIN
        </Link>
      </header>
      <h1 className="t-display mt-8 !text-[2.5rem]">Risks and terms</h1>
      <p className="mt-3 text-muted">Read this before you connect a wallet.</p>
      <div className="mt-8 space-y-7">
        {SECTIONS.map(([h, b]) => (
          <section key={h}>
            <h2 className="t-title !text-[1.125rem]">{h}</h2>
            <p className="mt-1.5 text-[0.9375rem] leading-[1.55] text-muted">{b}</p>
          </section>
        ))}
      </div>
      <p className="t-caption mt-10 text-faint">
        Operated by {OPERATOR}. Source code:{' '}
        <a href={REPO_URL} className="underline underline-offset-2" rel="noreferrer">
          {REPO_URL.replace('https://', '')}
        </a>
      </p>
    </div>
  );
}
