import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import './globals.css';
import { Providers } from './providers';

export const metadata: Metadata = {
  metadataBase: new URL('https://onchain.gl'),
  title: { default: 'ONCHAIN — small games, settled on-chain', template: '%s · ONCHAIN' },
  description: 'A collection of small on-chain games. First up: IBEX.',
  openGraph: { title: 'ONCHAIN', description: 'Small games, settled on-chain.', url: 'https://onchain.gl', siteName: 'ONCHAIN', type: 'website' },
};

export const viewport: Viewport = {
  themeColor: '#0a0a0b',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Providers>{children}</Providers>
      </body>
    </html>
  );
}
