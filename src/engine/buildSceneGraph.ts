/**
 * buildSceneGraph.ts — builds a self-contained three.js scene + camera from
 * a SceneJSON document, and applies keyframe animation at arbitrary times.
 *
 * This is the engine shared by the headless batch renderer (which needs
 * deterministic, React-free frame stepping) and the interactive viewport.
 */

import * as THREE from 'three'
import type { CameraConfig, CameraCut, SceneJSON, Vec3 } from '../schema/sceneSchema'
import { withSceneDefaults } from '../schema/sceneSchema'
import { buildLights, getPresetLights } from './lights'
import { createObject3D, setObjectOpacity, type CreateObjectOptions } from './createObject3D'
import { sampleNumber, sampleVec3 } from './animation'

/** fov (degrees) from a 36mm-sensor focal length in mm. */
export function focalLengthToFov(mm: number): number {
  return THREE.MathUtils.radToDeg(2 * Math.atan(36 / (2 * mm)))
}

/** Apply a CameraConfig to a PerspectiveCamera (position + look-at + fov). */
export function applyCameraConfig(camera: THREE.PerspectiveCamera, cam: CameraConfig) {
  camera.position.fromArray(cam.position)
  if (cam.focalLength && !cam.fov) camera.fov = focalLengthToFov(cam.focalLength)
  else camera.fov = cam.fov ?? 50
  camera.near = cam.near ?? 0.1
  camera.far = cam.far ?? 1000
  camera.updateProjectionMatrix()
  camera.lookAt(new THREE.Vector3().fromArray(cam.target))
}

export function createCamera(cam: CameraConfig): THREE.PerspectiveCamera {
  const camera = new THREE.PerspectiveCamera(cam.fov ?? 50, 1, cam.near ?? 0.1, cam.far ?? 1000)
  camera.name = cam.name ?? cam.id ?? 'Camera'
  applyCameraConfig(camera, cam)
  return camera
}

/* ------------------------------------------------------------------ */
/* Animation application                                               */
/* ------------------------------------------------------------------ */

export interface ApplyTimeOptions {
  /** Object id to skip (the one currently dragged by the gizmo). */
  skipId?: string | null
  /** Set false to leave the camera untouched (interactive free-orbit mode). Default true. */
  applyCamera?: boolean
}

/** Collect id -> Object3D for every scene object under `root`. */
export function collectSceneObjects(root: THREE.Object3D): Map<string, THREE.Object3D> {
  const map = new Map<string, THREE.Object3D>()
  root.traverse((o) => {
    if (o.userData?.sceneObject && typeof o.userData.id === 'string') map.set(o.userData.id, o)
  })
  return map
}

/** True when the camera has continuous animation tracks or hard cuts. */
export function cameraHasAnimation(doc: SceneJSON): boolean {
  const a = doc.camera?.animation
  return !!(
    (a?.position && a.position.length) ||
    (a?.target && a.target.length) ||
    (a?.fov && a.fov.length) ||
    (doc.cameraCuts && doc.cameraCuts.length)
  )
}

/**
 * Apply all keyframe tracks of `doc` at time `t` (seconds) to the objects
 * under `root` and (optionally) to `camera`.
 *
 * - Objects without a track on a channel keep their base transform.
 * - Camera: base config is used before the first cut; cuts snap the camera
 *   instantly; continuous camera tracks (if present) override per channel.
 */
export function applyTimeToRoot(
  root: THREE.Object3D,
  camera: THREE.PerspectiveCamera | null,
  doc: SceneJSON,
  t: number,
  options: ApplyTimeOptions = {},
) {
  const byId = collectSceneObjects(root)

  for (const cfg of doc.objects) {
    if (options.skipId && cfg.id === options.skipId) continue
    const node = byId.get(cfg.id)
    if (!node) continue
    const anim = cfg.animation
    if (!anim) continue

    if (anim.position) {
      const v = sampleVec3(anim.position, t)
      if (v) node.position.set(v[0], v[1], v[2])
    }
    if (anim.rotation) {
      const v = sampleVec3(anim.rotation, t)
      if (v) node.rotation.set(v[0], v[1], v[2])
    }
    if (anim.scale) {
      const v = sampleVec3(anim.scale, t)
      if (v) node.scale.set(v[0], v[1], v[2])
    }
    if (anim.opacity) {
      const v = sampleNumber(anim.opacity, t)
      if (v !== undefined) setObjectOpacity(node, THREE.MathUtils.clamp(v, 0, 1))
    }
  }

  if (options.applyCamera !== false && camera) applyCameraTime(camera, doc, t)
}

/** Apply camera cuts + camera tracks at time `t`. No-op when neither exists. */
export function applyCameraTime(camera: THREE.PerspectiveCamera, doc: SceneJSON, t: number) {
  if (!cameraHasAnimation(doc)) return
  const s = sampleCamera(doc, t)
  camera.position.set(s.position[0], s.position[1], s.position[2])
  camera.fov = s.fov
  camera.updateProjectionMatrix()
  camera.lookAt(s.target[0], s.target[1], s.target[2])
}

/**
 * Resolve the effective camera state at time `t`: base config → hard cuts →
 * continuous animation tracks (in that order of override).
 */
export function sampleCamera(doc: SceneJSON, t: number): { position: Vec3; target: Vec3; fov: number } {
  const cam = doc.camera
  let position: Vec3 = cam.position
  let target: Vec3 = cam.target
  let fov = cam.focalLength && !cam.fov ? focalLengthToFov(cam.focalLength) : cam.fov ?? 50

  const cuts = doc.cameraCuts
  if (cuts && cuts.length) {
    let active: CameraCut | null = null
    for (const c of [...cuts].sort((a, b) => a.time - b.time)) {
      if (t >= c.time) active = c
    }
    if (active) {
      position = active.position
      target = active.target
      if (active.fov !== undefined) fov = active.fov
    }
  }

  const anim = cam.animation
  if (anim) {
    if (anim.position) {
      const v = sampleVec3(anim.position, t)
      if (v) position = v
    }
    if (anim.target) {
      const v = sampleVec3(anim.target, t)
      if (v) target = v
    }
    if (anim.fov) {
      const v = sampleNumber(anim.fov, t)
      if (v !== undefined) fov = v
    }
  }

  return { position, target, fov }
}

/* ------------------------------------------------------------------ */
/* Full graph (headless / batch)                                       */
/* ------------------------------------------------------------------ */

export interface SceneGraph {
  scene: THREE.Scene
  root: THREE.Group
  camera: THREE.PerspectiveCamera
  /** Apply animation at time t (seconds). */
  applyTime: (t: number) => void
  dispose: () => void
}

export interface BuildOptions {
  /** Extra callback when async objects (glTF) become ready. */
  onObjectReady?: CreateObjectOptions['onReady']
}

/**
 * Build a complete, standalone three.js scene from a SceneJSON document.
 * The interactive viewport mounts the same objects through React; the
 * headless renderer uses this pure path for deterministic frame stepping.
 */
export function buildSceneGraph(doc: SceneJSON, options: BuildOptions = {}): SceneGraph {
  const sceneDoc = withSceneDefaults(doc)
  const root = new THREE.Group()
  root.name = '__scene_root__'

  const byId = new Map<string, THREE.Object3D>()
  for (const cfg of sceneDoc.objects) {
    const node = createObject3D(cfg, { onReady: options.onObjectReady })
    byId.set(cfg.id, node)
  }
  // parent hierarchy (objects may reference parents defined anywhere in the array)
  for (const cfg of sceneDoc.objects) {
    const node = byId.get(cfg.id)!
    const parent = cfg.parent ? byId.get(cfg.parent) : undefined
    ;(parent ?? root).add(node)
  }

  const lights = buildLights(sceneDoc.lights && sceneDoc.lights.length ? sceneDoc.lights : getPresetLights(sceneDoc.settings?.lighting))
  root.add(lights)

  const scene = new THREE.Scene()
  scene.add(root)
  scene.background = new THREE.Color(sceneDoc.settings?.background ?? '#101014')
  if (sceneDoc.settings?.fog) {
    const f = sceneDoc.settings.fog
    scene.fog = new THREE.Fog(new THREE.Color(f.color), f.near, f.far)
  }

  const camera = createCamera(sceneDoc.camera)

  const applyTime = (t: number) => applyTimeToRoot(root, camera, sceneDoc, t)

  const dispose = () => {
    root.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (mesh.isMesh) {
        mesh.geometry?.dispose()
        const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
        for (const m of mats) m?.dispose()
      }
      const light = o as THREE.Light
      if (light.isLight && light.shadow) light.shadow.map?.dispose()
    })
    scene.clear()
  }

  return { scene, root, camera, applyTime, dispose }
}
