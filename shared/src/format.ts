import { PRICE_SCALE, USDC } from './constants';

export function priceToNumber(p: bigint): number {
  return Number(p) / Number(PRICE_SCALE);
}
export function priceFromNumber(n: number): bigint {
  return BigInt(Math.round(n * Number(PRICE_SCALE)));
}
export function usdcToNumber(a: bigint): number {
  return Number(a) / Number(USDC);
}
export function usdcFromNumber(n: number): bigint {
  return BigInt(Math.round(n * Number(USDC)));
}
