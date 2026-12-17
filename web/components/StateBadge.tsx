import type { EngineState } from '@ibex/shared';

const STYLE: Record<EngineState, { dot: string; label: string }> = {
  OPEN: { dot: 'bg-up', label: 'Open' },
  PAUSED: { dot: 'bg-warn', label: 'Paused' },
  HALTED: { dot: 'bg-down', label: 'Halted' },
};

export function StateBadge({ state, demo }: { state: EngineState; demo?: boolean }) {
  const s = STYLE[state];
  return (
    <span className="inline-flex h-8 items-center gap-1.5 rounded-full bg-white/8 px-3 text-[0.8125rem] font-medium" role="status" aria-label={`Market ${s.label}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${s.dot}`} />
      {demo ? 'Demo' : s.label}
    </span>
  );
}
