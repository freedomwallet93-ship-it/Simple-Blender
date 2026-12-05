/**
 * StudioAPI.ts — the global programmatic control surface for AI agents.
 *
 * Installed on `window.StudioAPI` at boot. Headless agents (Playwright /
 * Puppeteer) or browser consoles can drive the whole studio:
 *
 * ```js
 * await StudioAPI.loadScene({ version: 1, camera: {...}, objects: [...] })
 * StudioAPI.addObject({ id: 'hero', type: 'sphere' })
 * StudioAPI.addKeyframe('hero', 1.5, [0, 2, 0], 'position')
 * StudioAPI.setCamera([8, 4, 8], [0, 1, 0])
 * const video = await StudioAPI.renderVideo({ format: 'mp4', fps: 30 })
 * ```
 *
 * See README.md for the full reference.
 */

import type { Easing, ObjectConfig, SceneJSON, Vec3 } from '../schema/sceneSchema'
import { validateScene, type ValidationResult } from '../schema/sceneSchema'
import { renderContactSheet, renderVideo, type ContactSheetOptions, type ContactSheetResult, type RenderVideoOptions, type RenderVideoResult } from './renderer'
import { viewport } from './registry'
import { applyCameraConfig } from './buildSceneGraph'
import {
  exportSceneText,
  getDuration,
  getFps,
  getSceneSnapshot,
  getState,
  getTotalFrames,
  useStudio,
  type ObjectChannel,
} from '../store'

export interface RenderVideoSerializedResult {
  ok: boolean
  error?: string
  base64?: string
  filename?: string
  codec?: string
  width?: number
  height?: number
  fps?: number
  frames?: number
  duration?: number
  elapsedMs?: number
}

export interface StudioAPIType {
  /** Schema version implemented by this API. */
  readonly apiVersion: string
  /** Resolves true once the viewport has rendered its first frame. */
  ready: Promise<void>

  /* scene I/O */
  loadScene(json: unknown): ValidationResult
  loadSceneText(text: string): ValidationResult
  getScene(): SceneJSON
  exportScene(): string
  validateScene(json: unknown): ValidationResult

  /* objects */
  addObject(config: Partial<ObjectConfig> & { type: ObjectConfig['type'] }): string
  removeObject(id: string): void
  updateObject(id: string, patch: Partial<ObjectConfig>): void
  duplicateObject(id: string): string | null
  listObjects(): { id: string; type: string; name: string }[]
  select(id: string | null): void

  /* animation */
  addKeyframe(id: string, time: number, transform: number | Vec3, channel?: ObjectChannel, easing?: Easing): void
  removeKeyframe(id: string, channel: ObjectChannel, time: number): void
  addCameraKeyframe(channel: 'position' | 'target' | 'fov', time: number, value: number | Vec3): void
  clearAnimation(id: string): void

  /* camera */
  setCamera(position: Vec3, target?: Vec3): void
  setCameraFov(fov: number): void

  /* playback */
  play(): void
  pause(): void
  togglePlay(): void
  seek(time: number): void
  seekFrame(frame: number): void
  getState(): { time: number; frame: number; fps: number; duration: number; totalFrames: number; playing: boolean; selectedId: string | null; objectCount: number }

  /* output */
  renderVideo(options?: RenderVideoOptions): Promise<RenderVideoResult>
  /** JSON-serializable render for Playwright page.evaluate (includes base64). */
  renderVideoSerialized(options?: RenderVideoOptions): Promise<RenderVideoSerializedResult>
  /** Fast QA: render selected timestamps into ONE labeled PNG contact sheet. */
  renderContactSheet(options?: ContactSheetOptions): Promise<ContactSheetResult>
  screenshot(): string
}

let readyResolve: () => void
const readyPromise = new Promise<void>((r) => {
  readyResolve = r
})

/** Called by <Viewport> once the first frame has been drawn. */
export function signalStudioReady() {
  viewport.booted = true
  readyResolve()
}

function applyCameraToViewport(position: Vec3, target?: Vec3, fov?: number) {
  const cam = viewport.camera
  if (cam) {
    const doc = getState().scene.camera
    applyCameraConfig(cam, {
      ...doc,
      position,
      target: target ?? doc.target,
      fov: fov ?? doc.fov,
    })
    if (viewport.controls) {
      viewport.controls.target.fromArray(target ?? doc.target)
      viewport.controls.update()
    }
  }
}

export function installStudioAPI() {
  const api: StudioAPIType = {
    apiVersion: '1.0.0',
    ready: readyPromise,

    /* ---------- scene I/O ---------- */

    loadScene: (json) => {
      const result = useStudio.getState().setScene(json as SceneJSON, { resetUndo: true })
      if (result.ok) applyCameraBase()
      return result
    },

    loadSceneText: (text) => {
      const result = useStudio.getState().loadSceneText(text)
      if (result.ok) applyCameraBase()
      return result
    },

    getScene: () => getSceneSnapshot(),
    exportScene: () => exportSceneText(),
    validateScene: (json) => validateScene(json),

    /* ---------- objects ---------- */

    addObject: (config) => useStudio.getState().addObject(config),
    removeObject: (id) => useStudio.getState().removeObject(id),
    updateObject: (id, patch) => useStudio.getState().updateObject(id, patch),
    duplicateObject: (id) => useStudio.getState().duplicateObject(id),
    listObjects: () =>
      getState().scene.objects.map((o) => ({ id: o.id, type: o.type, name: o.name ?? o.id })),
    select: (id) => useStudio.getState().select(id),

    /* ---------- animation ---------- */

    addKeyframe: (id, time, transform, channel = 'position', easing) => {
      // convenience: allow StudioAPI.addKeyframe(id, time, [x,y,z]) for position
      const ch: ObjectChannel = channel
      useStudio.getState().addKeyframe(id, ch, time, transform as number | Vec3, easing)
    },

    removeKeyframe: (id, channel, time) => useStudio.getState().removeKeyframe(id, channel, time),

    addCameraKeyframe: (channel, time, value) => useStudio.getState().addCameraKeyframe(channel, time, value as number | Vec3),

    clearAnimation: (id) => useStudio.getState().clearAnimation(id),

    /* ---------- camera ---------- */

    setCamera: (position, target) => {
      const st = getState()
      st.updateCamera({ position: [...position] as Vec3, ...(target ? { target: [...target] as Vec3 } : {}) })
      applyCameraToViewport(position, target)
    },

    setCameraFov: (fov) => {
      getState().updateCamera({ fov })
      const cam = viewport.camera
      if (cam) {
        cam.fov = fov
        cam.updateProjectionMatrix()
      }
    },

    /* ---------- playback ---------- */

    play: () => useStudio.getState().setPlaying(true),
    pause: () => useStudio.getState().setPlaying(false),
    togglePlay: () => useStudio.getState().togglePlaying(),
    seek: (time) => {
      useStudio.getState().setPlaying(false)
      useStudio.getState().setTime(time)
    },
    seekFrame: (frame) => {
      useStudio.getState().setPlaying(false)
      useStudio.getState().setFrame(frame)
    },

    getState: () => {
      const s = getState()
      const fps = getFps()
      return {
        time: s.time,
        frame: Math.round(s.time * fps),
        fps,
        duration: getDuration(),
        totalFrames: getTotalFrames(),
        playing: s.playing,
        selectedId: s.selectedId,
        objectCount: s.scene.objects.length,
      }
    },

    /* ---------- output ---------- */

    renderVideo: (options = {}) => renderVideo(options),

    renderVideoSerialized: async (options = {}) => {
      const result = await renderVideo({ ...options, includeBase64: true, trackProgress: true })
      if (!result.ok) return { ok: false, error: result.error }
      return {
        ok: true,
        base64: result.base64,
        filename: result.filename,
        codec: result.codec,
        width: result.width,
        height: result.height,
        fps: result.fps,
        frames: result.frames,
        duration: result.duration,
        elapsedMs: result.elapsedMs,
      }
    },

    renderContactSheet: (options = {}) => renderContactSheet(options),

    screenshot: () => {
      const gl = viewport.gl
      if (!gl) throw new Error('Viewport not ready yet.')
      return gl.domElement.toDataURL('image/png')
    },
  }

  ;(window as any).StudioAPI = api
  return api
}

/** Re-apply the base camera config of the current scene to the viewport. */
export function applyCameraBase() {
  const cam = getState().scene.camera
  applyCameraToViewport(cam.position, cam.target, cam.fov)
}
