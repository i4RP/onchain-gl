/**
 * NYSE/Nasdaq regular-session calendar (09:30–16:00 America/New_York).
 * Fail-closed: a year that is not listed here is treated as closed.
 */
const HOLIDAYS: Record<number, string[]> = {
  2026: ['01-01', '01-19', '02-16', '04-03', '05-25', '06-19', '07-03', '09-07', '11-26', '12-25'],
  2027: ['01-01', '01-18', '02-15', '03-26', '05-31', '06-18', '07-05', '09-06', '11-25', '12-24'],
};
/** 13:00 ET closes. */
const EARLY_CLOSES: Record<number, string[]> = {
  2026: ['11-27', '12-24'],
  2027: ['11-26'],
};

const OPEN_MIN = 9 * 60 + 30;
const CLOSE_MIN = 16 * 60;
const EARLY_CLOSE_MIN = 13 * 60;

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/New_York',
  hourCycle: 'h23',
  weekday: 'short',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export type MarketClosedReason = 'WEEKEND' | 'HOLIDAY' | 'PRE_MARKET' | 'AFTER_HOURS' | 'UNKNOWN_CALENDAR';

export interface MarketStatus {
  open: boolean;
  reason?: MarketClosedReason;
}

export function marketStatus(nowMs: number): MarketStatus {
  const p: Record<string, string> = {};
  for (const part of fmt.formatToParts(new Date(nowMs))) p[part.type] = part.value;
  const year = Number(p.year);
  const md = `${p.month}-${p.day}`;
  const minutes = Number(p.hour) * 60 + Number(p.minute);

  const holidays = HOLIDAYS[year];
  if (!holidays) return { open: false, reason: 'UNKNOWN_CALENDAR' };
  if (p.weekday === 'Sat' || p.weekday === 'Sun') return { open: false, reason: 'WEEKEND' };
  if (holidays.includes(md)) return { open: false, reason: 'HOLIDAY' };
  const close = EARLY_CLOSES[year]?.includes(md) ? EARLY_CLOSE_MIN : CLOSE_MIN;
  if (minutes < OPEN_MIN) return { open: false, reason: 'PRE_MARKET' };
  if (minutes >= close) return { open: false, reason: 'AFTER_HOURS' };
  return { open: true };
}

/** Next open/close transition, scanned minute by minute (max 10 days). */
export function nextMarketTransition(nowMs: number): number | null {
  const cur = marketStatus(nowMs).open;
  const start = Math.floor(nowMs / 60_000) * 60_000 + 60_000;
  for (let t = start; t < start + 10 * 24 * 3600_000; t += 60_000) {
    if (marketStatus(t).open !== cur) return t;
  }
  return null;
}
