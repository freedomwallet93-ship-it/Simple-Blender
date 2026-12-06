/**
 * animation.ts — deterministic keyframe sampling, looping & procedural drivers.
 *
 * Pure TypeScript (no three.js import) so it can be unit-tested in Node
 * and shared between the interactive viewport and the headless renderer.
 *
 * Time is always in SECONDS. Interpolation happens per-channel between a
 * keyframe and the NEXT keyframe, using the LEFT keyframe's `easing`:
 *   - 'linear' (default): lerp
 *   - 'bezier':           smooth ease-in/out (cubic hermite / smoothstep)
 *   - 'step':             hold left value (hard cut)
 *
 * Tracks may set `loop: true`: time wraps inside [first, last) so a short
 * cycle repeats across the whole timeline without duplicated keyframes.
 *
 * Drivers (spin / oscillate / orbit / bounce) are evaluated closed-form at
 * t — zero per-frame state, zero physics overhead.
 */

import type { Driver, Easing, Keyframe, Track, Vec3 } from '../schema/sceneSchema'
import { unwrapTrack } from '../schema/sceneSchema'

export type TrackValue = number | Vec3

const smoothstep = (u: number) => u * u * (3 - 2 * u)

/** Interpolate a single scalar. */
export function lerpScalar(a: number, b: number, u: number, easing: Easing = 'linear'): number {
  if (easing === 'step') return a
  const t = easing === 'bezier' ? smoothstep(u) : u
  return a + (b - a) * t
}

/** Interpolate two Vec3 values component-wise. */
export function lerpVec3(a: Vec3, b: Vec3, u: number, easing: Easing = 'linear'): Vec3 {
  return [lerpScalar(a[0], b[0], u, easing), lerpScalar(a[1], b[1], u, easing), lerpScalar(a[2], b[2], u, easing)]
}

/** Return a copy of the track's keyframes sorted by time. */
export function sortTrack(keyframes: Keyframe[]): Keyframe[] {
  return [...keyframes].sort((a, b) => a.time - b.time)
}

/**
 * Resolve loop wrapping for a track at time t.
 * With loop enabled and a positive cycle, wraps t into [first, last).
 */
function wrapTime(keyframes: Keyframe[], t: number, loop: boolean): number {
  if (!loop || keyframes.length < 2) return t
  const first = keyframes[0].time
  const last = keyframes[keyframes.length - 1].time
  const cycle = last - first
  if (cycle <= 0) return t
  if (t < first || t >= last) {
    t = first + (((t - first) % cycle) + cycle) % cycle
  }
  return t
}

/**
 * Sample a keyframe track (plain array or `{ keyframes, loop }`) at time `t`.
 * Returns `undefined` for an empty/missing track so callers can fall back
 * to the object's base value.
 */
export function sampleTrack(track: Track | undefined, t: number, defaultLoop = false): TrackValue | undefined {
  const { keyframes: raw, loop: trackLoop } = unwrapTrack(track)
  if (!raw || raw.length === 0) return undefined
  const loop = trackLoop || defaultLoop

  const sorted = isOutOfOrder(raw) ? sortTrack(raw) : raw
  const effectiveLoop = loop && !isOutOfOrder(raw)
  const st = wrapTime(sorted, t, effectiveLoop)

  const first = sorted[0]
  if (st <= first.time) return cloneValue(first.value)
  const last = sorted[sorted.length - 1]
  if (st >= last.time) return cloneValue(last.value)

  // binary search for the segment [i, i+1]
  let lo = 0
  let hi = sorted.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid].time <= st) lo = mid
    else hi = mid
  }
  const a = sorted[lo]
  const b = sorted[lo + 1]
  const span = b.time - a.time
  const u = span <= 0 ? 1 : (st - a.time) / span
  const easing = a.easing ?? 'linear'
  return interpolate(a.value, b.value, u, easing)
}

/** Sample and coerce to a Vec3 (returns undefined for empty/invalid). */
export function sampleVec3(track: Track | undefined, t: number, defaultLoop = false): Vec3 | undefined {
  const v = sampleTrack(track, t, defaultLoop)
  if (v === undefined) return undefined
  return Array.isArray(v) ? (v as Vec3) : [v, v, v]
}

/** Sample and coerce to a number (returns undefined for empty/invalid). */
export function sampleNumber(track: Track | undefined, t: number, defaultLoop = false): number | undefined {
  const v = sampleTrack(track, t, defaultLoop)
  if (v === undefined) return undefined
  return Array.isArray(v) ? (v as Vec3)[0] : v
}

function interpolate(a: TrackValue, b: TrackValue, u: number, easing: Easing): TrackValue {
  const aIsVec = Array.isArray(a)
  const bIsVec = Array.isArray(b)
  if (aIsVec && bIsVec) return lerpVec3(a as Vec3, b as Vec3, u, easing)
  const an = aIsVec ? (a as Vec3)[0] : (a as number)
  const bn = bIsVec ? (b as Vec3)[0] : (b as number)
  return lerpScalar(an, bn, u, easing)
}

function cloneValue(v: TrackValue): TrackValue {
  return Array.isArray(v) ? ([...v] as Vec3) : v
}

function isOutOfOrder(track: Keyframe[]): boolean {
  for (let i = 1; i < track.length; i++) if (track[i].time < track[i - 1].time) return true
  return false
}

/** Index of a keyframe at `time` (within epsilon), or -1. Operates on the raw array. */
export function findKeyframeIndex(track: Keyframe[] | undefined, time: number, eps = 1e-4): number {
  if (!track) return -1
  for (let i = 0; i < track.length; i++) if (Math.abs(track[i].time - time) < eps) return i
  return -1
}

/**
 * Insert or replace a keyframe at `time`. Returns a NEW plain keyframe array.
 * Existing keyframes within epsilon of `time` are replaced.
 */
export function upsertKeyframe(track: Keyframe[] | undefined, time: number, value: TrackValue, easing?: Easing): Keyframe[] {
  const next = track ? track.filter((k) => Math.abs(k.time - time) >= 1e-4) : []
  next.push(easing ? { time, value: cloneValue(value), easing } : { time, value: cloneValue(value) })
  return sortTrack(next)
}

/** Remove a keyframe at `time` (within epsilon). Returns a NEW plain array. */
export function removeKeyframeAt(track: Keyframe[] | undefined, time: number, eps = 1e-4): Keyframe[] {
  if (!track) return []
  return track.filter((k) => Math.abs(k.time - time) >= eps)
}

/** Whether a track has any keyframes (accepts both track shapes). */
export function trackHasKeys(track: Track | undefined): boolean {
  return unwrapTrack(track).keyframes.length > 0
}

/* ------------------------------------------------------------------ */
/* Procedural drivers                                                  */
/* ------------------------------------------------------------------ */

export interface DriverEffect {
  /** Added to rotation (radians). */
  rotationDelta?: Vec3
  /** Added to position. */
  positionDelta?: Vec3
  /** Added to scale. */
  scaleDelta?: Vec3
  /** Sets position ABSOLUTELY (orbit overrides keyframed position). */
  positionAbsolute?: Vec3
}

const AXIS_INDEX: Record<'x' | 'y' | 'z', 0 | 1 | 2> = { x: 0, y: 1, z: 2 }

/**
 * Evaluate one driver at time t (deterministic, closed-form).
 * Returns the deltas/absolute position to apply on top of keyframes.
 */
/**
 * Catmull-Rom point on a polyline of control points, u in [0,1] over the WHOLE
 * path (endpoints clamped). Pure TS — animation.ts must never import three.
 */
export function catmullRomPoint(points: Vec3[], u: number): Vec3 {
  const n = points.length
  if (n === 0) return [0, 0, 0]
  if (n === 1) return [...points[0]] as Vec3
  const uu = Math.min(1, Math.max(0, u))
  const segs = n - 1
  const t = uu * segs
  const i = Math.min(segs - 1, Math.floor(t))
  const f = t - i
  const p0 = points[Math.max(0, i - 1)]
  const p1 = points[i]
  const p2 = points[i + 1]
  const p3 = points[Math.min(n - 1, i + 2)]
  const out: Vec3 = [0, 0, 0]
  for (let k = 0; k < 3; k++) {
    const a0 = p1[k]
    const a1 = 0.5 * (p2[k] - p0[k])
    const a2 = p0[k] - 2.5 * p1[k] + 2 * p2[k] - 0.5 * p3[k]
    const a3 = 0.5 * (p3[k] - p0[k]) + 1.5 * (p1[k] - p2[k])
    out[k] = a0 + a1 * f + a2 * f * f + a3 * f * f * f
  }
  return out
}

/** Tangent (normalized) of the Catmull-Rom path at u via central difference. */
export function catmullRomTangent(points: Vec3[], u: number): Vec3 {
  const eps = 1e-3
  const a = catmullRomPoint(points, Math.max(0, u - eps))
  const b = catmullRomPoint(points, Math.min(1, u + eps))
  const d: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]]
  const len = Math.hypot(d[0], d[1], d[2])
  if (len < 1e-9) return [0, 0, 1]
  return [d[0] / len, d[1] / len, d[2] / len]
}

/**
 * Deterministic screen-shake offset at time `t` (port of Mesh2Motion
 * CameraShake: decaying sine waves at three frequencies per axis).
 */
export function cameraShakeOffset(
  shakes: { time: number; duration: number; intensity?: number }[],
  t: number,
): Vec3 {
  let ox = 0
  let oy = 0
  let oz = 0
  for (const sh of shakes) {
    const dt = t - sh.time
    if (dt < 0 || dt > sh.duration) continue
    const decay = 1 - dt / sh.duration
    const strength = (sh.intensity ?? 0.02) * decay
    const e = dt * 2 * Math.PI
    ox += Math.sin(e * 3.1) * strength
    oy += Math.sin(e * 4.7) * strength
    oz += Math.sin(e * 2.3) * strength
  }
  return [ox, oy, oz]
}

export function evalDriver(driver: Driver, t: number): DriverEffect {
  switch (driver.type) {
    case 'spin': {
      const d: Vec3 = [0, 0, 0]
      d[AXIS_INDEX[driver.axis]] = driver.speed * t
      return { rotationDelta: d }
    }
    case 'oscillate': {
      const v = driver.amp * Math.sin(2 * Math.PI * driver.freq * t + (driver.phase ?? 0))
      const d: Vec3 = [0, 0, 0]
      d[AXIS_INDEX[driver.axis]] = v
      if (driver.prop === 'position') return { positionDelta: d }
      if (driver.prop === 'rotation') return { rotationDelta: d }
      return { scaleDelta: d }
    }
    case 'orbit': {
      const theta = driver.speed * t + (driver.phase ?? 0)
      const [cx, cy, cz] = driver.center
      if ((driver.axis ?? 'y') === 'z') {
        return { positionAbsolute: [cx + Math.cos(theta) * driver.radius, cy + Math.sin(theta) * driver.radius, cz] }
      }
      return { positionAbsolute: [cx + Math.cos(theta) * driver.radius, cy, cz + Math.sin(theta) * driver.radius] }
    }
    case 'bounce': {
      const axis = driver.axis ?? 'y'
      const u = driver.freq * t + (driver.phase ?? 0)
      const v = driver.amp * Math.abs(Math.sin(Math.PI * u))
      const d: Vec3 = [0, 0, 0]
      d[AXIS_INDEX[axis]] = v
      return { positionDelta: d }
    }
    case 'followPath': {
      const pts = driver.points
      if (!Array.isArray(pts) || pts.length < 2 || !(driver.duration > 0)) return {}
      let u = t / driver.duration
      if (driver.loop !== false) u = u - Math.floor(u) // wrap
      else u = Math.min(1, Math.max(0, u))
      const effect: DriverEffect = { positionAbsolute: catmullRomPoint(pts, u) }
      if (driver.orient) {
        // +Z forward (arrow convention): yaw from tangent XY, pitch from Y
        const tan = catmullRomTangent(pts, u)
        const ry = Math.atan2(tan[0], tan[2])
        const rx = -Math.atan2(tan[1], Math.hypot(tan[0], tan[2]))
        effect.rotationDelta = [rx, ry, 0]
      }
      return effect
    }
    default:
      return {}
  }
}

/** Combine several driver effects into one (summing deltas, last absolute wins). */
export function combineEffects(effects: DriverEffect[]): DriverEffect {
  const out: DriverEffect = {}
  for (const e of effects) {
    if (e.rotationDelta) out.rotationDelta = add3(out.rotationDelta, e.rotationDelta)
    if (e.positionDelta) out.positionDelta = add3(out.positionDelta, e.positionDelta)
    if (e.scaleDelta) out.scaleDelta = add3(out.scaleDelta, e.scaleDelta)
    if (e.positionAbsolute) out.positionAbsolute = e.positionAbsolute
  }
  return out
}

function add3(a: Vec3 | undefined, b: Vec3): Vec3 {
  if (!a) return [...b] as Vec3
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]]
}
