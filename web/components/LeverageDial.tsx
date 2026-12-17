'use client';

import { animate, motion, useMotionValue, useMotionValueEvent, useReducedMotion, useTransform, type MotionValue } from 'motion/react';
import { useEffect, useRef, useState } from 'react';
import { VelocityTracker, appleSpring, haptic, project, rubberClamp } from '@/lib/spring';

const STEP = 76;

interface Props {
  stops: number[];
  max: number;
  value: number;
  onChange: (v: number) => void;
}

/**
 * A ruler you can throw. Drag tracks 1:1, edges rubber-band, a flick projects
 * its resting point and snaps to the nearest stop with the release velocity.
 */
export function LeverageDial({ stops, max, value, onChange }: Props) {
  const reduce = useReducedMotion();
  const usable = stops.filter((s) => s <= max);
  const last = usable.length - 1;
  const index = Math.max(0, usable.indexOf(value));
  const x = useMotionValue(-index * STEP);
  const [near, setNear] = useState(index);
  const nearRef = useRef(index);
  const anim = useRef<ReturnType<typeof animate> | null>(null);
  const drag = useRef<{ id: number; startX: number; startOffset: number; moved: boolean } | null>(null);
  const tracker = useRef(new VelocityTracker());
  const box = useRef<HTMLDivElement>(null);

  // The readout follows the ruler continuously, not just when the gesture ends.
  useMotionValueEvent(x, 'change', (v) => {
    const i = Math.max(0, Math.min(last, Math.round(-v / STEP)));
    if (i !== nearRef.current) {
      nearRef.current = i;
      setNear(i);
      if (drag.current) haptic(4);
    }
  });

  const snapTo = (i: number, velocity = 0) => {
    const target = Math.max(0, Math.min(last, i));
    anim.current?.stop();
    if (reduce) x.set(-target * STEP);
    else {
      const flicked = Math.abs(velocity) > 250;
      anim.current = animate(x, -target * STEP, { ...appleSpring(0.34, flicked ? 0.8 : 1), velocity, restDelta: 0.3 });
    }
    if (usable[target] !== value) onChange(usable[target]!);
  };

  // External changes (e.g. max leverage lowered) move the ruler.
  useEffect(() => {
    if (!drag.current && Math.round(-x.get() / STEP) !== index) snapTo(index);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [index]);

  const onPointerDown = (e: React.PointerEvent) => {
    anim.current?.stop();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { id: e.pointerId, startX: e.clientX, startOffset: x.get(), moved: false };
    tracker.current.reset();
    tracker.current.add(e.clientX);
  };
  const onPointerMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    const dx = e.clientX - d.startX;
    if (!d.moved && Math.abs(dx) < 6) return; // hysteresis before committing to a drag
    d.moved = true;
    tracker.current.add(e.clientX);
    x.set(rubberClamp(d.startOffset + dx, -last * STEP, 0, 240));
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d || d.id !== e.pointerId) return;
    drag.current = null;
    if (!d.moved) {
      // Tap: go to the stop under the finger.
      const rect = box.current!.getBoundingClientRect();
      const fromCenter = e.clientX - (rect.left + rect.width / 2);
      return snapTo(Math.round((-x.get() + fromCenter) / STEP));
    }
    const v = tracker.current.velocity();
    snapTo(Math.round(-(x.get() + project(v, 0.996)) / STEP), v);
  };
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') snapTo(index - 1);
    else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') snapTo(index + 1);
    else if (e.key === 'Home') snapTo(0);
    else if (e.key === 'End') snapTo(last);
    else return;
    e.preventDefault();
  };

  return (
    <div>
      <div className="flex items-baseline justify-between px-1">
        <span className="t-label text-faint">Leverage</span>
        <span className="tnum text-[1.75rem] font-semibold leading-none tracking-[-0.03em]">
          {usable[near]}
          <span className="ml-0.5 text-[1.1rem] text-muted">×</span>
        </span>
      </div>
      <div
        ref={box}
        role="slider"
        tabIndex={0}
        aria-label="Leverage"
        aria-valuemin={usable[0]}
        aria-valuemax={usable[last]}
        aria-valuenow={value}
        aria-valuetext={`${value}x`}
        onKeyDown={onKeyDown}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        className="relative mt-2 h-[4.25rem] cursor-grab touch-none select-none overflow-hidden rounded-2xl bg-fill outline-none focus-visible:ring-2 focus-visible:ring-white/70 active:cursor-grabbing"
        style={{
          maskImage: 'linear-gradient(to right, transparent, #000 22%, #000 78%, transparent)',
          WebkitMaskImage: 'linear-gradient(to right, transparent, #000 22%, #000 78%, transparent)',
        }}
      >
        <div aria-hidden className="absolute left-1/2 top-2 h-[calc(100%-1rem)] w-[4.25rem] -translate-x-1/2 rounded-xl bg-white/10 shadow-[inset_0_1px_0_rgb(255_255_255/0.12)]" />
        <motion.div className="absolute left-1/2 top-0 flex h-full" style={{ x, marginLeft: -STEP / 2 }}>
          {usable.map((s, i) => (
            <Stop key={s} label={s} i={i} x={x} />
          ))}
        </motion.div>
      </div>
    </div>
  );
}

function Stop({ label, i, x }: { label: number; i: number; x: MotionValue<number> }) {
  const dist = useTransform(x, (v) => Math.min(1, Math.abs(v + i * STEP) / STEP));
  const opacity = useTransform(dist, [0, 1], [1, 0.42]);
  const scale = useTransform(dist, [0, 1], [1, 0.82]);
  return (
    <motion.div style={{ width: STEP, opacity, scale }} className="tnum grid h-full shrink-0 place-items-center text-[1.0625rem] font-semibold tracking-[-0.01em]">
      {label}×
    </motion.div>
  );
}
