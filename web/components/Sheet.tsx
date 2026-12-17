'use client';

import { animate, motion, useMotionValue, useReducedMotion, useTransform } from 'motion/react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { VelocityTracker, appleSpring, project, rubberband } from '@/lib/spring';

interface Props {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}

/**
 * Bottom sheet. Tracks the finger 1:1 from where it was grabbed, rubber-bands
 * upward, decides open/closed from the projected resting point, hands the
 * release velocity to the spring, and can be re-grabbed mid-flight.
 */
export function Sheet({ open, onClose, title, children }: Props) {
  const reduce = useReducedMotion();
  const [mounted, setMounted] = useState(open);
  const y = useMotionValue(0);
  const height = useRef(600);
  const panel = useRef<HTMLDivElement>(null);
  const anim = useRef<ReturnType<typeof animate> | null>(null);
  const drag = useRef<{ id: number; startY: number; startOffset: number; moved: boolean } | null>(null);
  const tracker = useRef(new VelocityTracker());
  const scrim = useTransform(y, (v) => Math.max(0, Math.min(1, 1 - v / height.current)));

  const settle = useCallback(
    (to: 'open' | 'closed', velocity = 0) => {
      anim.current?.stop();
      const target = to === 'open' ? 0 : height.current;
      const done = () => {
        if (to === 'closed') setMounted(false);
      };
      if (reduce) {
        y.set(target);
        done();
        return;
      }
      // Bounce only when the gesture itself carried momentum.
      const flicked = Math.abs(velocity) > 300;
      anim.current = animate(y, target, {
        ...appleSpring(flicked ? 0.3 : 0.38, flicked && to === 'open' ? 0.8 : 1),
        velocity,
        restDelta: 0.5,
        onComplete: done,
      });
    },
    [reduce, y],
  );

  useEffect(() => {
    if (open) setMounted(true);
    else if (mounted) settle('closed');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  // Enter from the bottom once the panel is measured.
  useEffect(() => {
    if (!mounted || !open || !panel.current) return;
    height.current = panel.current.getBoundingClientRect().height;
    y.set(height.current);
    settle('open');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mounted]);

  useEffect(() => {
    if (!mounted) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      window.removeEventListener('keydown', onKey);
      document.body.style.overflow = prev;
    };
  }, [mounted, onClose]);

  if (!mounted) return null;

  const onPointerDown = (e: React.PointerEvent) => {
    anim.current?.stop(); // grab from the live value, never the target
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, startY: e.clientY, startOffset: y.get(), moved: false };
    tracker.current.reset();
    tracker.current.add(e.clientY);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dy = e.clientY - d.startY;
    if (!d.moved && Math.abs(dy) < 4) return;
    d.moved = true;
    tracker.current.add(e.clientY);
    const next = d.startOffset + dy;
    y.set(next < 0 ? rubberband(next, height.current) : next);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    const v = tracker.current.velocity();
    if (!d.moved) return settle('open');
    const projected = y.get() + project(v);
    if (projected > height.current * 0.5) {
      settle('closed', v);
      onClose();
    } else settle('open', v);
  };

  return (
    <div className="fixed inset-0 z-50" role="dialog" aria-modal="true" aria-label={title}>
      <motion.div className="absolute inset-0 bg-black/60" style={{ opacity: scrim }} onPointerDown={onClose} />
      <motion.div
        ref={panel}
        style={{ y }}
        className="glass-thick absolute inset-x-0 bottom-0 mx-auto flex max-h-[88dvh] w-full max-w-[30rem] flex-col rounded-t-[1.75rem] pb-[max(1.25rem,env(safe-area-inset-bottom))]"
      >
        <div
          className="shrink-0 cursor-grab touch-none px-5 pb-3 pt-2.5 active:cursor-grabbing"
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <div className="mx-auto mb-3 h-1.5 w-9 rounded-full bg-white/25" />
          <div className="flex items-center justify-between">
            <h2 className="t-title">{title}</h2>
            <button
              type="button"
              aria-label="Close"
              onPointerDown={(e) => e.stopPropagation()}
              onClick={onClose}
              className="press grid h-8 w-8 place-items-center rounded-full bg-white/10 text-muted"
            >
              <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden>
                <path d="M1.5 1.5l9 9m0-9l-9 9" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
        <div className="no-scrollbar min-h-0 overflow-y-auto overscroll-contain px-5">{children}</div>
      </motion.div>
    </div>
  );
}
