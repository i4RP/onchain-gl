/** Two horns over a ridge. */
export function IbexMark({ size = 28 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden>
      <path d="M13 25c-1-9-4-15-10-18 8 0 13 6 13 14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M19 25c1-9 4-15 10-18-8 0-13 6-13 14" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round" opacity=".55" />
    </svg>
  );
}

export function Wordmark() {
  return <span className="text-[0.9375rem] font-semibold tracking-[0.14em]">ONCHAIN</span>;
}
