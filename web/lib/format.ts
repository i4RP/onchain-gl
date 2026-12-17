export function usd(n: number, digits = 2) {
  return n.toLocaleString('en-US', { minimumFractionDigits: digits, maximumFractionDigits: digits });
}
export function signedUsd(n: number) {
  const sign = n > 0 ? '+' : n < 0 ? '−' : '';
  const a = Math.abs(n);
  // Sub-cent results are real money on a 250 ms round; never round them to $0.00.
  return `${sign}$${usd(a, a > 0 && a < 0.01 ? 4 : 2)}`;
}
export function compact(n: number) {
  if (Math.abs(n) >= 1000) return n.toLocaleString('en-US', { notation: 'compact', maximumFractionDigits: 1 });
  return usd(n, n % 1 === 0 ? 0 : 2);
}
export function shortAddr(a?: string) {
  return a ? `${a.slice(0, 6)}…${a.slice(-4)}` : '';
}
export function tokens(n: number) {
  return n.toLocaleString('en-US', { maximumFractionDigits: n < 10 ? 3 : 1 });
}
