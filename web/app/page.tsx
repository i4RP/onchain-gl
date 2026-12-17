import Link from 'next/link';
import { IbexMark, Wordmark } from '@/components/Logo';
import { OPERATOR, REPO_URL } from '@/lib/config';

function Ridge() {
  return (
    <svg viewBox="0 0 400 160" preserveAspectRatio="none" className="absolute inset-x-0 top-6 h-[55%] w-full" aria-hidden>
      <defs>
        <linearGradient id="ridge" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff" stopOpacity=".16" />
          <stop offset="1" stopColor="#fff" stopOpacity="0" />
        </linearGradient>
      </defs>
      <path d="M0 118 34 104 58 112 92 78 118 92 150 60 176 74 214 38 240 58 268 44 300 70 330 30 362 52 400 22V160H0Z" fill="url(#ridge)" />
      <path d="M0 118 34 104 58 112 92 78 118 92 150 60 176 74 214 38 240 58 268 44 300 70 330 30 362 52 400 22" fill="none" stroke="#f5f5f7" strokeWidth="1.5" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>
  );
}

export default function Home() {
  return (
    <div className="mx-auto min-h-dvh w-full max-w-[64rem] px-4">
      <header className="flex h-14 items-center justify-between">
        <Wordmark />
        <a href={REPO_URL} className="press text-[0.875rem] text-muted" rel="noreferrer">
          Source
        </a>
      </header>

      <main>
        <h1 className="t-display mt-10 max-w-[12ch] sm:mt-16">Small games, settled on-chain.</h1>
        <p className="mt-4 max-w-[34ch] text-[1.0625rem] leading-[1.45] text-muted">Open source. Rules you can read. Every result is signed and written to the chain.</p>

        <h2 className="t-label mt-12 text-faint">Games</h2>
        <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          <Link href="/ibex" className="press card group relative block h-64 overflow-hidden p-5">
            <Ridge />
            <div className="relative flex h-full flex-col justify-between">
              <div className="flex items-center justify-between">
                <IbexMark size={30} />
                <span className="inline-flex h-7 items-center gap-1.5 rounded-full bg-black/40 px-2.5 text-[0.75rem] font-medium">
                  <span className="h-1.5 w-1.5 rounded-full bg-up" />
                  Play
                </span>
              </div>
              <div>
                <div className="t-title">IBEX</div>
                <p className="mt-1 text-[0.9375rem] leading-[1.4] text-muted">Long or short NVIDIA. Up to 100×. Settled a quarter of a second later.</p>
              </div>
            </div>
          </Link>
          {['Second game', 'Third game'].map((n) => (
            <div key={n} className="card flex h-64 flex-col justify-end p-5 opacity-50" aria-disabled>
              <div className="t-title text-muted">{n}</div>
              <p className="mt-1 text-[0.9375rem] text-faint">In the workshop.</p>
            </div>
          ))}
        </div>
      </main>

      <footer className="t-caption mt-16 space-y-1.5 pb-10 text-faint">
        <p>
          © 2026 {OPERATOR} · MIT licensed ·{' '}
          <Link href="/terms" className="underline underline-offset-2">
            Risks and terms
          </Link>
        </p>
        <p>Games here are experimental and unaudited. Nothing on this site is investment advice or an offer of any financial product.</p>
      </footer>
    </div>
  );
}
