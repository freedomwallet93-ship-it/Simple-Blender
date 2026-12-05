/**
 * animation.ts — deterministic keyframe sampling & interpolation.
 *
 * Pure TypeScript (no three.js import) so it can be unit-tested in Node
 * and shared between the interactive viewport and the headless renderer.
 *
 * Time is always in SECONDS. Interpolation happens per-channel between a
 * keyframe and the NEXT keyframe, using the LEFT keyframe's `easing`:
 *   - 'linear' (default): lerp
 *   - 'bezier':           smoothstep ease-in/out (cubic hermite)
 *   - 'step':             hold left value (hard cut)
 *
 * Values outside the track clamp to the first / last keyframe.
 */

import type { Easing, Keyframe, Vec3 } from '../schema/sceneSchema'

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

/** Return a copy of the track sorted by time (stable for equal times: later wins). */
export function sortTrack<T extends Keyframe>(track: T[]): T[] {
  return [...track].sort((a, b) => a.time - b.time)
}

/**
 * Sample a keyframe track at time `t`.
 * Returns `undefined` for an empty/missing track so callers can fall back
 * to the object's base transform.
 */
export function sampleTrack(track: Keyframe[] | undefined, t: number): TrackValue | undefined {
  if (!track || track.length === 0) return undefined
  const sorted = track.length > 1 && isOutOfOrder(track) ? sortTrack(track) : track
  const first = sorted[0]
  if (t <= first.time) return cloneValue(first.value)
  const last = sorted[sorted.length - 1]
  if (t >= last.time) return cloneValue(last.value)

  // binary search for the segment [i, i+1]
  let lo = 0
  let hi = sorted.length - 1
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1
    if (sorted[mid].time <= t) lo = mid
    else hi = mid
  }
  const a = sorted[lo]
  const b = sorted[lo + 1]
  const span = b.time - a.time
  const u = span <= 0 ? 1 : (t - a.time) / span
  const easing = a.easing ?? 'linear'
  return interpolate(a.value, b.value, u, easing)
}

/** Sample and coerce to a Vec3 (returns undefined for empty/invalid). */
export function sampleVec3(track: Keyframe[] | undefined, t: number): Vec3 | undefined {
  const v = sampleTrack(track, t)
  if (v === undefined) return undefined
  return Array.isArray(v) ? (v as Vec3) : [v, v, v]
}

/** Sample and coerce to a number (returns undefined for empty/invalid). */
export function sampleNumber(track: Keyframe[] | undefined, t: number): number | undefined {
  const v = sampleTrack(track, t)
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

/** Index of a keyframe at `time` (within epsilon), or -1. */
export function findKeyframeIndex(track: Keyframe[] | undefined, time: number, eps = 1e-4): number {
  if (!track) return -1
  for (let i = 0; i < track.length; i++) if (Math.abs(track[i].time - time) < eps) return i
  return -1
}

/**
 * Insert or replace a keyframe at `time`. Returns a NEW array.
 * Existing keyframes within epsilon of `time` are replaced.
 */
export function upsertKeyframe(track: Keyframe[] | undefined, time: number, value: TrackValue, easing?: Easing): Keyframe[] {
  const next = track ? track.filter((k) => Math.abs(k.time - time) >= 1e-4) : []
  next.push(easing ? { time, value: cloneValue(value), easing } : { time, value: cloneValue(value) })
  return sortTrack(next)
}

/** Remove a keyframe at `time` (within epsilon). Returns a NEW array. */
export function removeKeyframeAt(track: Keyframe[] | undefined, time: number, eps = 1e-4): Keyframe[] {
  if (!track) return []
  return track.filter((k) => Math.abs(k.time - time) >= eps)
}
