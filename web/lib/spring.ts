/**
 * Motion primitives, following Apple's "Designing Fluid Interfaces":
 * springs described by damping ratio + response, momentum projection,
 * rubber-banding, and a pointer velocity tracker for velocity handoff.
 */

/** Convert Apple's (dampingRatio, response) into physical spring parameters (mass = 1). */
export function appleSpring(response = 0.4, dampingRatio = 1) {
  const stiffness = Math.pow((2 * Math.PI) / response, 2);
  const damping = (4 * Math.PI * dampingRatio) / response;
  return { type: 'spring' as const, stiffness, damping, mass: 1 };
}

/** Where a value moving at `velocity` (px/s) comes to rest under scroll-style deceleration. */
export function project(velocity: number, decelerationRate = 0.998) {
  return ((velocity / 1000) * decelerationRate) / (1 - decelerationRate);
}

/** Progressive resistance past a boundary. */
export function rubberband(overshoot: number, dimension: number, constant = 0.55) {
  return (overshoot * dimension * constant) / (dimension + constant * Math.abs(overshoot));
}

/** Clamp with rubber-banding outside [min, max]. */
export function rubberClamp(value: number, min: number, max: number, dimension: number) {
  if (value < min) return min + rubberband(value - min, dimension);
  if (value > max) return max + rubberband(value - max, dimension);
  return value;
}

/** Keeps a short history of pointer positions to read the release velocity. */
export class VelocityTracker {
  private samples: { t: number; v: number }[] = [];
  reset() {
    this.samples.length = 0;
  }
  add(value: number, t = performance.now()) {
    this.samples.push({ t, v: value });
    while (this.samples.length > 2 && t - this.samples[0]!.t > 100) this.samples.shift();
  }
  /** px/s over the last ~100ms; 0 if the pointer rested before release. */
  velocity(now = performance.now()) {
    const s = this.samples;
    if (s.length < 2) return 0;
    const last = s[s.length - 1]!;
    if (now - last.t > 80) return 0;
    const first = s[0]!;
    const dt = last.t - first.t;
    return dt > 0 ? ((last.v - first.v) / dt) * 1000 : 0;
  }
}

/** Fires on the same frame as the visual change. No-op where unsupported. */
export function haptic(pattern: number | number[] = 8) {
  if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
    try {
      navigator.vibrate(pattern);
    } catch {
      /* ignore */
    }
  }
}
