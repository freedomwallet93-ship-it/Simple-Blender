/**
 * store.ts — the single source of truth for the studio (zustand).
 *
 * Everything (viewport, outliner, properties, timeline, StudioAPI) reads
 * and mutates the scene document through the actions defined here.
 * Mutations are immutable (new objects/arrays) so React re-renders cleanly,
 * and every significant mutation pushes an undo snapshot.
 */

import { create } from 'zustand'
import type { CameraConfig, Easing, Keyframe, ObjectAnimation, ObjectConfig, SceneJSON, SceneSettings, Vec3 } from './schema/sceneSchema'
import { createDefaultScene, parseScene, SCENE_VERSION, validateScene, type ValidationResult } from './schema/sceneSchema'
import { findKeyframeIndex, removeKeyframeAt, upsertKeyframe, type TrackValue } from './engine/animation'
import { unwrapTrack, type Track } from './schema/sceneSchema'
import { getPresetLights } from './engine/lights'

export type GizmoMode = 'translate' | 'rotate' | 'scale'
export type TransformChannel = 'position' | 'rotation' | 'scale'
export type ObjectChannel = TransformChannel | 'opacity' | 'progress' | 'ghost' | 'clip'
export type CameraChannel = 'position' | 'target' | 'fov'

const MAX_UNDO = 60
const UNDO_THROTTLE_MS = 400

const deepClone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T

interface StudioState {
  scene: SceneJSON
  selectedId: string | null
  /** Current playback time in seconds. */
  time: number
  playing: boolean
  autoKey: boolean
  gizmoMode: GizmoMode
  showGrid: boolean
  /** True while a transform gizmo drag is in progress. */
  gizmoDragging: boolean
  undoStack: string[]
  redoStack: string[]
  lastPushAt: number
  /** Increments whenever the scene document is replaced wholesale (load/new). */
  sceneEpoch: number

  /* --- scene-level actions --- */
  setScene: (doc: SceneJSON, opts?: { resetUndo?: boolean }) => ValidationResult
  loadSceneText: (text: string) => ValidationResult
  newScene: () => void
  updateSettings: (patch: Partial<SceneSettings>) => void
  setLightingPreset: (preset: NonNullable<SceneSettings['lighting']>) => void
  updateCamera: (patch: Partial<CameraConfig>) => void

  /* --- object actions --- */
  addObject: (config: Partial<ObjectConfig> & { type: ObjectConfig['type'] }) => string
  removeObject: (id: string) => void
  updateObject: (id: string, patch: Partial<ObjectConfig>) => void
  duplicateObject: (id: string) => string | null

  /* --- selection / playback --- */
  select: (id: string | null) => void
  setTime: (t: number) => void
  setFrame: (frame: number) => void
  setPlaying: (p: boolean) => void
  togglePlaying: () => void
  setAutoKey: (v: boolean) => void
  setGizmoMode: (m: GizmoMode) => void
  setShowGrid: (v: boolean) => void
  setGizmoDragging: (v: boolean) => void

  /* --- keyframes --- */
  addKeyframe: (id: string, channel: ObjectChannel, time: number, value: TrackValue, easing?: Easing) => void
  removeKeyframe: (id: string, channel: ObjectChannel, time: number) => void
  addCameraKeyframe: (channel: CameraChannel, time: number, value: TrackValue, easing?: Easing) => void
  removeCameraKeyframe: (channel: CameraChannel, time: number) => void
  clearAnimation: (id: string) => void

  /* --- undo / redo --- */
  pushUndo: (force?: boolean) => void
  undo: () => void
  redo: () => void
}

function snapshotOf(scene: SceneJSON): string {
  return JSON.stringify(scene)
}

export const useStudio = create<StudioState>((set, get) => {
  /** Push an undo snapshot (throttled unless forced). */
  const pushUndo = (force = false) => {
    const st = get()
    const now = Date.now()
    if (!force && now - st.lastPushAt < UNDO_THROTTLE_MS && st.undoStack.length > 0) return
    const snap = snapshotOf(st.scene)
    if (st.undoStack[st.undoStack.length - 1] === snap) return
    const undoStack = [...st.undoStack, snap].slice(-MAX_UNDO)
    set({ undoStack, redoStack: [], lastPushAt: now })
  }

  /** Immutably replace one object inside the scene. */
  const replaceObject = (scene: SceneJSON, id: string, updater: (o: ObjectConfig) => ObjectConfig): SceneJSON => {
    let found = false
    const objects = scene.objects.map((o) => {
      if (o.id !== id) return o
      found = true
      return updater(o)
    })
    if (!found) return scene
    return { ...scene, objects }
  }

  return {
    scene: createDefaultScene(),
    selectedId: null,
    time: 0,
    playing: false,
    autoKey: false,
    gizmoMode: 'translate',
    showGrid: true,
    gizmoDragging: false,
    undoStack: [],
    redoStack: [],
    lastPushAt: 0,
    sceneEpoch: 0,

    /* ---------------- scene ---------------- */

    setScene: (doc, opts) => {
      const result = validateScene(doc)
      if (!result.ok || !result.scene) return result
      const st = get()
      if (!opts?.resetUndo) pushUndo(true)
      const scene = deepClone(result.scene)
      set({
        scene,
        selectedId: null,
        time: 0,
        playing: false,
        undoStack: opts?.resetUndo ? [] : st.undoStack,
        redoStack: opts?.resetUndo ? [] : st.redoStack,
        sceneEpoch: st.sceneEpoch + 1,
      })
      return result
    },

    loadSceneText: (text) => {
      const parsed = parseScene(text)
      if (!parsed.ok || !parsed.scene) return parsed
      return get().setScene(parsed.scene)
    },

    newScene: () => {
      pushUndo(true)
      const st = get()
      set({
        scene: createDefaultScene(),
        selectedId: null,
        time: 0,
        playing: false,
        sceneEpoch: st.sceneEpoch + 1,
      })
    },

    updateSettings: (patch) => {
      pushUndo()
      set((s) => ({ scene: { ...s.scene, settings: { fps: 30, duration: 5, width: 1280, height: 720, background: '#101014', lighting: 'studio', shadow: true, ...s.scene.settings, ...patch } } }))
    },

    setLightingPreset: (preset) => {
      pushUndo(true)
      set((s) => ({
        scene: {
          ...s.scene,
          settings: { ...s.scene.settings, lighting: preset },
          // bake the rig so exported scene.json is self-contained
          lights: getPresetLights(preset),
        },
      }))
    },

    updateCamera: (patch) => {
      pushUndo()
      set((s) => ({ scene: { ...s.scene, camera: { ...s.scene.camera, ...patch } } }))
    },

    /* ---------------- objects ---------------- */

    addObject: (config) => {
      pushUndo(true)
      const st = get()
      const base = config.id && config.id.length > 0 ? config.id : `${config.type}_${Math.random().toString(36).slice(2, 7)}`
      let id = base
      let n = 1
      const existing = new Set(st.scene.objects.map((o) => o.id))
      while (existing.has(id)) id = `${base}_${++n}`

      const obj: ObjectConfig = {
        position: [0, config.type === 'plane' ? 0 : 0.5, 0],
        ...config,
        id,
      }
      set({ scene: { ...st.scene, objects: [...st.scene.objects, obj] }, selectedId: id })
      return id
    },

    removeObject: (id) => {
      pushUndo(true)
      set((s) => {
        const objects = s.scene.objects
          .filter((o) => o.id !== id)
          .map((o) => (o.parent === id ? { ...o, parent: undefined } : o))
        return {
          scene: { ...s.scene, objects },
          selectedId: s.selectedId === id ? null : s.selectedId,
        }
      })
    },

    updateObject: (id, patch) => {
      pushUndo()
      set((s) => ({ scene: replaceObject(s.scene, id, (o) => ({ ...o, ...patch })) }))
    },

    duplicateObject: (id) => {
      pushUndo(true)
      const st = get()
      const src = st.scene.objects.find((o) => o.id === id)
      if (!src) return null
      let newId = `${src.id}_copy`
      let n = 1
      const existing = new Set(st.scene.objects.map((o) => o.id))
      while (existing.has(newId)) newId = `${src.id}_copy_${++n}`
      const clone = deepClone(src)
      clone.id = newId
      clone.name = `${src.name ?? src.id} Copy`
      clone.parent = src.parent
      if (clone.position) clone.position = [clone.position[0] + 1, clone.position[1], clone.position[2] + 1]
      set({ scene: { ...st.scene, objects: [...st.scene.objects, clone] }, selectedId: newId })
      return newId
    },

    /* ---------------- selection / playback ---------------- */

    select: (id) => set({ selectedId: id }),
    setTime: (t) => {
      const dur = get().scene.settings?.duration ?? 5
      set({ time: Math.min(Math.max(0, t), dur) })
    },
    setFrame: (frame) => {
      const st = get()
      const fps = st.scene.settings?.fps ?? 30
      st.setTime(frame / fps)
    },
    setPlaying: (p) => set({ playing: p }),
    togglePlaying: () => set((s) => ({ playing: !s.playing })),
    setAutoKey: (v) => set({ autoKey: v }),
    setGizmoMode: (m) => set({ gizmoMode: m }),
    setShowGrid: (v) => set({ showGrid: v }),
    setGizmoDragging: (v) => set({ gizmoDragging: v }),

    /* ---------------- keyframes ---------------- */

    addKeyframe: (id, channel, time, value, easing) => {
      pushUndo()
      set((s) => ({
        scene: replaceObject(s.scene, id, (o) => {
          const anim: ObjectAnimation = { ...(o.animation ?? {}) }
          anim[channel] = rewrapTrack(anim[channel], (kf) => upsertKeyframe(kf, time, value, easing))
          return { ...o, animation: anim }
        }),
      }))
    },

    removeKeyframe: (id, channel, time) => {
      pushUndo()
      set((s) => ({
        scene: replaceObject(s.scene, id, (o) => {
          const anim: ObjectAnimation = { ...(o.animation ?? {}) }
          const next = removeKeyframeAt(unwrapTrack(anim[channel]).keyframes, time)
          if (next.length === 0) delete anim[channel]
          else anim[channel] = rewrapTrack(anim[channel], () => next)
          if (Object.keys(anim).length === 0) {
            const { animation: _drop, ...rest } = o
            return rest as ObjectConfig
          }
          return { ...o, animation: anim }
        }),
      }))
    },

    addCameraKeyframe: (channel, time, value, easing) => {
      pushUndo()
      set((s) => {
        const cam = s.scene.camera
        const anim = { ...(cam.animation ?? {}) }
        anim[channel] = rewrapTrack(anim[channel], (kf) => upsertKeyframe(kf, time, value, easing))
        return { scene: { ...s.scene, camera: { ...cam, animation: anim } } }
      })
    },

    removeCameraKeyframe: (channel, time) => {
      pushUndo()
      set((s) => {
        const cam = s.scene.camera
        const anim = { ...(cam.animation ?? {}) }
        const next = removeKeyframeAt(unwrapTrack(anim[channel]).keyframes, time)
        if (next.length === 0) delete anim[channel]
        else anim[channel] = rewrapTrack(anim[channel], () => next)
        const camera: CameraConfig = { ...cam }
        if (Object.keys(anim).length === 0) delete camera.animation
        else camera.animation = anim
        return { scene: { ...s.scene, camera } }
      })
    },

    clearAnimation: (id) => {
      pushUndo(true)
      set((s) => ({
        scene: replaceObject(s.scene, id, (o) => {
          const { animation: _drop, ...rest } = o
          return rest as ObjectConfig
        }),
      }))
    },

    /* ---------------- undo / redo ---------------- */

    pushUndo,

    undo: () => {
      const st = get()
      if (st.undoStack.length === 0) return
      const prev = st.undoStack[st.undoStack.length - 1]
      const current = snapshotOf(st.scene)
      const result = validateScene(JSON.parse(prev))
      if (!result.ok || !result.scene) return
      set({
        scene: result.scene,
        undoStack: st.undoStack.slice(0, -1),
        redoStack: [...st.redoStack, current].slice(-MAX_UNDO),
        selectedId: null,
        playing: false,
        sceneEpoch: st.sceneEpoch + 1,
      })
    },

    redo: () => {
      const st = get()
      if (st.redoStack.length === 0) return
      const next = st.redoStack[st.redoStack.length - 1]
      const current = snapshotOf(st.scene)
      const result = validateScene(JSON.parse(next))
      if (!result.ok || !result.scene) return
      set({
        scene: result.scene,
        redoStack: st.redoStack.slice(0, -1),
        undoStack: [...st.undoStack, current].slice(-MAX_UNDO),
        selectedId: null,
        playing: false,
        sceneEpoch: st.sceneEpoch + 1,
      })
    },
  }
})

/* ------------------------------------------------------------------ */
/* Selectors / helpers                                                 */
/* ------------------------------------------------------------------ */

export const getState = useStudio.getState
export const subscribe = useStudio.subscribe

export function getSelectedObject(): ObjectConfig | null {
  const { scene, selectedId } = getState()
  if (!selectedId) return null
  return scene.objects.find((o) => o.id === selectedId) ?? null
}

export function getFps(): number {
  return getState().scene.settings?.fps ?? 30
}

export function getDuration(): number {
  return getState().scene.settings?.duration ?? 5
}

export function getTotalFrames(): number {
  return Math.max(1, Math.round(getDuration() * getFps()))
}

/** Deep copy of the current scene document (safe to hand out). */
export function getSceneSnapshot(): SceneJSON {
  return deepClone(getState().scene)
}

/**
 * Re-wrap a mutated keyframe array back into the track's original shape,
 * preserving a `loop: true` flag.
 */
function rewrapTrack(track: Track | undefined, mutate: (kf: Keyframe[]) => Keyframe[]): Track {
  const { keyframes, loop } = unwrapTrack(track)
  const next = mutate(keyframes)
  return loop ? { keyframes: next, loop: true } : next
}

/** Toggle a keyframe for an object channel at the current time. */
export function toggleObjectKeyframe(id: string, channel: ObjectChannel) {
  const st = getState()
  const obj = st.scene.objects.find((o) => o.id === id)
  if (!obj) return
  const track = obj.animation?.[channel]
  const t = st.time
  if (findKeyframeIndex(unwrapTrack(track).keyframes, t) >= 0) {
    st.removeKeyframe(id, channel, t)
  } else {
    const value = valueForObjectChannel(obj, channel)
    if (value === undefined) return
    st.addKeyframe(id, channel, t, value)
  }
}

export function toggleCameraKeyframe(channel: CameraChannel) {
  const st = getState()
  const track = st.scene.camera.animation?.[channel]
  const t = st.time
  if (findKeyframeIndex(unwrapTrack(track).keyframes, t) >= 0) {
    st.removeCameraKeyframe(channel, t)
  } else {
    const cam = st.scene.camera
    let value: TrackValue
    if (channel === 'position') value = [...cam.position] as Vec3
    else if (channel === 'target') value = [...cam.target] as Vec3
    else value = cam.fov ?? 50
    st.addCameraKeyframe(channel, t, value)
  }
}

function valueForObjectChannel(obj: ObjectConfig, channel: ObjectChannel): TrackValue | undefined {
  switch (channel) {
    case 'position':
      return [...(obj.position ?? [0, 0, 0])] as Vec3
    case 'rotation':
      return [...(obj.rotation ?? [0, 0, 0])] as Vec3
    case 'scale':
      return [...(obj.scale ?? [1, 1, 1])] as Vec3
    case 'opacity':
      return obj.material?.opacity ?? 1
    case 'progress':
      return obj.geometry?.progress ?? 1
    case 'ghost':
      return obj.material?.ghost ?? 0
    case 'clip':
      return obj.material?.clippingPlane?.constant ?? 0
  }
}

/** Export the current scene as pretty JSON text. */
export function exportSceneText(): string {
  return JSON.stringify(getSceneSnapshot(), null, 2)
}

export { SCENE_VERSION }
