'use client';

import { useEffect, useRef } from 'react';
import type { PriceStore, Round } from '@/lib/game/types';

const WINDOW_MS = 24_000;
const PAD_RIGHT = 64;
const UP = '#30d158';
const DOWN = '#ff453a';

interface Props {
  prices: PriceStore;
  rounds: Round[];
  /** t_order of the round currently waiting for its settlement price. */
  pendingTs: number | null;
  dimmed: boolean;
}

/** Live price ridge on a canvas, drawn on the display clock. */
export function RidgeChart({ prices, rounds, pendingTs, dimmed }: Props) {
  const ref = useRef<HTMLCanvasElement>(null);
  const live = useRef({ rounds, pendingTs, dimmed });
  live.current = { rounds, pendingTs, dimmed };

  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext('2d')!;
    let raf = 0;
    let w = 0;
    let h = 0;
    let lo = 0;
    let hi = 0;
    let shown = 0;

    const resize = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3);
      const r = canvas.getBoundingClientRect();
      w = r.width;
      h = r.height;
      canvas.width = Math.round(w * dpr);
      canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const ro = new ResizeObserver(resize);
    ro.observe(canvas);
    resize();

    const draw = () => {
      raf = requestAnimationFrame(draw);
      const now = Date.now();
      const pts = prices.points();
      ctx.clearRect(0, 0, w, h);
      if (pts.length < 2 || w === 0) return;

      const t0 = now - WINDOW_MS;
      const plotW = w - PAD_RIGHT;
      const X = (ts: number) => ((ts - t0) / WINDOW_MS) * plotW;

      let first = pts.length - 1;
      while (first > 0 && pts[first - 1]!.ts >= t0 - 500) first--;
      let min = Infinity;
      let max = -Infinity;
      for (let i = first; i < pts.length; i++) {
        const p = pts[i]!.price;
        if (p < min) min = p;
        if (p > max) max = p;
      }
      const latest = pts[pts.length - 1]!.price;
      // Keep a minimum span so a quiet tape does not look like an earthquake.
      const minSpan = latest * 0.0006;
      if (max - min < minSpan) {
        const mid = (max + min) / 2;
        min = mid - minSpan / 2;
        max = mid + minSpan / 2;
      }
      const pad = (max - min) * 0.22;
      min -= pad;
      max += pad;
      if (lo === 0) {
        lo = min;
        hi = max;
        shown = latest;
      }
      // Ease the scale and the head toward their targets from their current values.
      lo += (min - lo) * 0.08;
      hi += (max - hi) * 0.08;
      shown += (latest - shown) * 0.35;
      const Y = (p: number) => h - 10 - ((p - lo) / (hi - lo)) * (h - 20);

      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.beginPath();
      for (let i = first; i < pts.length; i++) {
        const x = X(pts[i]!.ts);
        const y = Y(pts[i]!.price);
        if (i === first) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      const headX = plotW;
      const headY = Y(shown);
      ctx.lineTo(headX, headY);

      const { dimmed: dim, rounds: rs, pendingTs: pend } = live.current;
      const ink = dim ? 'rgba(235,235,245,0.4)' : 'rgba(245,245,247,0.95)';
      ctx.strokeStyle = ink;
      ctx.lineWidth = 1.75;
      ctx.stroke();

      ctx.lineTo(headX, h);
      ctx.lineTo(X(pts[first]!.ts), h);
      ctx.closePath();
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, dim ? 'rgba(255,255,255,0.04)' : 'rgba(255,255,255,0.11)');
      g.addColorStop(1, 'rgba(255,255,255,0)');
      ctx.fillStyle = g;
      ctx.fill();

      // Settled rounds: entry and exit on the ridge.
      for (const r of rs) {
        if (r.settleTs < t0) continue;
        const c = r.pnl > 0 ? UP : r.pnl < 0 ? DOWN : 'rgba(235,235,245,0.6)';
        const x0 = X(r.ts);
        const x1 = Math.max(X(r.settleTs), x0 + 3);
        const y0 = Y(r.entry);
        const y1 = Y(r.exit);
        const fade = Math.min(1, (r.settleTs - t0) / 4000);
        ctx.globalAlpha = fade;
        ctx.strokeStyle = c;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.moveTo(x0, y0);
        ctx.lineTo(x1, y1);
        ctx.stroke();
        ctx.fillStyle = c;
        ctx.beginPath();
        ctx.arc(x1, y1, 3.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.globalAlpha = 1;
      }

      // Round in flight: the entry level, held until the settlement price lands.
      if (pend) {
        const p0 = prices.at(pend);
        if (p0) {
          ctx.setLineDash([3, 4]);
          ctx.strokeStyle = 'rgba(245,245,247,0.55)';
          ctx.lineWidth = 1;
          ctx.beginPath();
          ctx.moveTo(X(pend), Y(p0));
          ctx.lineTo(w, Y(p0));
          ctx.stroke();
          ctx.setLineDash([]);
        }
      }

      ctx.fillStyle = dim ? 'rgba(235,235,245,0.12)' : 'rgba(255,255,255,0.16)';
      ctx.beginPath();
      ctx.arc(headX, headY, 9, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(headX, headY, 3.5, 0, Math.PI * 2);
      ctx.fill();
    };
    raf = requestAnimationFrame(draw);
    return () => {
      cancelAnimationFrame(raf);
      ro.disconnect();
    };
  }, [prices]);

  return <canvas ref={ref} className="block h-full w-full" role="img" aria-label="NVDA live price, last 24 seconds" />;
}
