'use client';

import { useState } from 'react';
import { GameScreen } from '@/components/GameScreen';
import { LIVE_AVAILABLE } from '@/lib/config';
import { useDemoGame } from '@/lib/game/demo';
import { useLiveGame } from '@/lib/game/live';

function Demo({ onToggle }: { onToggle?: () => void }) {
  return <GameScreen game={useDemoGame()} onToggleMode={onToggle} canGoLive={LIVE_AVAILABLE} />;
}
function Live({ onToggle }: { onToggle: () => void }) {
  return <GameScreen game={useLiveGame()} onToggleMode={onToggle} canGoLive />;
}

export function Game() {
  const [demo, setDemo] = useState(!LIVE_AVAILABLE);
  if (!LIVE_AVAILABLE) return <Demo />;
  return demo ? <Demo onToggle={() => setDemo(false)} /> : <Live onToggle={() => setDemo(true)} />;
}
