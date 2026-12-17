import type { Metadata } from 'next';
import { Game } from './Game';

export const metadata: Metadata = {
  title: 'IBEX — NVDA in a quarter second',
  description: 'Pick a side on NVIDIA. Settled 250 ms later, on-chain. Experimental and unaudited.',
};

export default function Page() {
  return <Game />;
}
