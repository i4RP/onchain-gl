import type { NextConfig } from 'next';

const config: NextConfig = {
  transpilePackages: ['@ibex/shared'],
  reactStrictMode: true,
};

export default config;
