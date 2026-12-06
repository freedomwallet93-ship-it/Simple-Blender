/**
 * buildSceneGraph.ts — builds a self-contained three.js scene + camera from
 * a SceneJSON document, and applies keyframe animation, procedural drivers
 * and constraints deterministically at arbitrary times.
 *
 * This is the engine shared by the headless batch renderer (which needs
 * deterministic, React-free frame stepping) and the interactive viewport.
 */

import * as THREE from 'three'
import type { CameraConfig, CameraCut, ObjectConfig, SceneJSON, Vec3 } from '../schema/sceneSchema'
import { withSceneDefaults } from '../schema/sceneSchema'
import { buildLights, getPresetLights } from './lights'
import {
  applyClipping,
  applyGhost,
  applyArcProgress,
  createObject3D,
  disposeObject,
  setObjectOpacity,
  updateEmitter,
  type CreateObjectOptions,
} from './createObject3D'
import { cameraShakeOffset, combineEffects, evalDriver, sampleNumber, sampleVec3, trackHasKeys } from './animation'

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

export interface ApplyTimeResult {
  /** Effective camera look-at target after cuts/tracks/constraints (for orbit-controls sync). */
  cameraTarget?: Vec3
}

/** Collect id -> Object3D for every scene object under `root`. */
export function collectSceneObjects(root: THREE.Object3D): Map<string, THREE.Object3D> {
  const map = new Map<string, THREE.Object3D>()
  root.traverse((o) => {
    if (o.userData?.sceneObject && typeof o.userData.id === 'string') map.set(o.userData.id, o)
  })
  return map
}

/** The drawable content of a node (unwraps a pivot hinge when present). */
function contentOf(node: THREE.Object3D): THREE.Object3D {
  const hinge = node.userData.hinge as THREE.Object3D | undefined
  return hinge?.children[0] ?? node
}

/** True when the camera has continuous tracks, hard cuts, or a lookAt constraint. */
export function cameraHasAnimation(doc: SceneJSON): boolean {
  const a = doc.camera?.animation
  return !!(
    (a?.position && trackHasKeys(a.position)) ||
    (a?.target && trackHasKeys(a.target)) ||
    (a?.fov && trackHasKeys(a.fov)) ||
    (doc.cameraCuts && doc.cameraCuts.length) ||
    (doc.camera?.constraints && doc.camera.constraints.length) ||
    (doc.cameraShakes && doc.cameraShakes.length)
  )
}

const _worldPos = new THREE.Vector3()

/**
 * Apply keyframe tracks, procedural drivers, constraints and per-frame
 * channels (emitters, glTF mixers, ghost / clip / progress) at time `t`.
 *
 * Order: keyframes → drivers → (pass 2) lookAt constraints → camera.
 */
export function applyTimeToRoot(
  root: THREE.Object3D,
  camera: THREE.PerspectiveCamera | null,
  doc: SceneJSON,
  t: number,
  options: ApplyTimeOptions = {},
): ApplyTimeResult {
  const byId = collectSceneObjects(root)
  const result: ApplyTimeResult = {}

  /* pass 1 — transforms, drivers, per-frame channels */
  for (const cfg of doc.objects) {
    if (options.skipId && cfg.id === options.skipId) continue
    const node = byId.get(cfg.id)
    if (!node) continue

    const anim = cfg.animation
    const defaultLoop = anim?.loop === true
    const hinge = node.userData.hinge as THREE.Object3D | undefined
    const rotTarget = hinge ?? node

    if (anim) {
      if (anim.position && trackHasKeys(anim.position)) {
        const v = sampleVec3(anim.position, t, defaultLoop)
        if (v) node.position.set(v[0], v[1], v[2])
      }
      if (anim.rotation && trackHasKeys(anim.rotation)) {
        const v = sampleVec3(anim.rotation, t, defaultLoop)
        if (v) rotTarget.rotation.set(v[0], v[1], v[2])
      }
      if (anim.scale && trackHasKeys(anim.scale)) {
        const v = sampleVec3(anim.scale, t, defaultLoop)
        if (v) node.scale.set(v[0], v[1], v[2])
      }
      if (anim.opacity && trackHasKeys(anim.opacity)) {
        const v = sampleNumber(anim.opacity, t, defaultLoop)
        if (v !== undefined) setObjectOpacity(node, THREE.MathUtils.clamp(v, 0, 1))
      }
    }

    /* procedural drivers (deterministic, closed-form) */
    if (cfg.drivers && cfg.drivers.length) {
      const fx = combineEffects(cfg.drivers.map((d) => evalDriver(d, t)))
      if (fx.rotationDelta) {
        rotTarget.rotation.x += fx.rotationDelta[0]
        rotTarget.rotation.y += fx.rotationDelta[1]
        rotTarget.rotation.z += fx.rotationDelta[2]
      }
      if (fx.positionDelta) {
        node.position.x += fx.positionDelta[0]
        node.position.y += fx.positionDelta[1]
        node.position.z += fx.positionDelta[2]
      }
      if (fx.scaleDelta) {
        node.scale.x = Math.max(0.001, node.scale.x + fx.scaleDelta[0])
        node.scale.y = Math.max(0.001, node.scale.y + fx.scaleDelta[1])
        node.scale.z = Math.max(0.001, node.scale.z + fx.scaleDelta[2])
      }
      if (fx.positionAbsolute) {
        node.position.set(fx.positionAbsolute[0], fx.positionAbsolute[1], fx.positionAbsolute[2])
      }
    }

    /* per-frame channels */

    // dashedArc reveal (animatable progress, else geometry base)
    if (cfg.type === 'dashedArc') {
      let progress = cfg.geometry?.progress ?? 1
      if (anim?.progress && trackHasKeys(anim.progress)) {
        const v = sampleNumber(anim.progress, t, defaultLoop)
        if (v !== undefined) progress = v
      }
      const content = contentOf(node) as THREE.Mesh
      if ((content as any).isMesh) applyArcProgress(content, progress)
    }

    // ghost X-ray dissolve
    const ghostTrack = anim?.ghost
    if (ghostTrack && trackHasKeys(ghostTrack)) {
      const v = sampleNumber(ghostTrack, t, defaultLoop)
      if (v !== undefined) applyGhost(node, v)
    } else if (cfg.material?.ghost !== undefined && cfg.material.ghost > 0) {
      applyGhost(node, cfg.material.ghost)
    }

    // clipping plane (animated constant, or local-space planes that follow motion)
    if (cfg.material?.clippingPlane) {
      const clipTrack = anim?.clip
      let clipValue: number | undefined
      if (clipTrack && trackHasKeys(clipTrack)) clipValue = sampleNumber(clipTrack, t, defaultLoop)
      if (clipValue !== undefined || cfg.material.clippingPlane.space === 'local') {
        applyClipping(node, cfg, clipValue)
      }
    }

    // deterministic glTF clip playback
    const mixer = node.userData.mixer as THREE.AnimationMixer | undefined
    if (mixer) mixer.setTime(t * (node.userData.clipSpeed ?? 1))

    // deterministic multi-clip sequence (characterEngine) — pure function of t
    const sequence = node.userData.sequence as { seek(t: number): void } | undefined
    if (sequence) sequence.seek(t)

    // per-node keyframe animation inside a .glb (nodeAnimations)
    const nodeAnims = node.userData.nodeAnims as { node: THREE.Object3D; tracks: { position?: any; rotation?: any; scale?: any; loop?: boolean } }[] | undefined
    if (nodeAnims) {
      for (const na of nodeAnims) {
        const loop = na.tracks.loop === true
        if (na.tracks.position && trackHasKeys(na.tracks.position)) {
          const v = sampleVec3(na.tracks.position, t, loop)
          if (v) na.node.position.set(v[0], v[1], v[2])
        }
        if (na.tracks.rotation && trackHasKeys(na.tracks.rotation)) {
          const v = sampleVec3(na.tracks.rotation, t, loop)
          if (v) na.node.rotation.set(v[0], v[1], v[2])
        }
        if (na.tracks.scale && trackHasKeys(na.tracks.scale)) {
          const v = sampleVec3(na.tracks.scale, t, loop)
          if (v) na.node.scale.set(v[0], v[1], v[2])
        }
      }
    }

    // instanced particle emitter
    if (cfg.type === 'emitter') {
      const content = contentOf(node)
      if ((content as THREE.InstancedMesh).isInstancedMesh) {
        updateEmitter(content as THREE.InstancedMesh, cfg.geometry, t)
      }
    }
  }

  /* pass 2 — lookAt constraints (targets now at their final positions) */
  for (const cfg of doc.objects) {
    if (!cfg.constraints) continue
    const node = byId.get(cfg.id)
    if (!node) continue
    const look = cfg.constraints.find((c) => c.type === 'lookAt')
    if (!look || look.type !== 'lookAt') continue
    const target = byId.get(look.targetId)
    if (!target) continue
    target.getWorldPosition(_worldPos)
    const rotTarget = (node.userData.hinge as THREE.Object3D | undefined) ?? node
    rotTarget.lookAt(_worldPos)
  }

  /* camera: cuts/tracks, then lookAt constraint override */
  if (options.applyCamera !== false && camera) {
    applyCameraTime(camera, doc, t)
    const camLook = doc.camera?.constraints?.find((c) => c.type === 'lookAt')
    if (camLook && camLook.type === 'lookAt') {
      const target = byId.get(camLook.targetId)
      if (target) {
        target.getWorldPosition(_worldPos)
        camera.lookAt(_worldPos)
        result.cameraTarget = [_worldPos.x, _worldPos.y, _worldPos.z]
      }
    } else if (cameraHasAnimation(doc)) {
      result.cameraTarget = sampleCamera(doc, t).target
    }
  }

  return result
}

/** Apply camera cuts + camera tracks at time `t`. No-op when neither exists. */
export function applyCameraTime(camera: THREE.PerspectiveCamera, doc: SceneJSON, t: number) {
  const a = doc.camera?.animation
  const hasTracks = !!((a?.position && trackHasKeys(a.position)) || (a?.target && trackHasKeys(a.target)) || (a?.fov && trackHasKeys(a.fov)))
  const hasCuts = !!(doc.cameraCuts && doc.cameraCuts.length)
  const shakes = doc.cameraShakes ?? []
  if (!hasTracks && !hasCuts && shakes.length === 0) return

  if (hasTracks || hasCuts) {
    const s = sampleCamera(doc, t)
    camera.position.set(s.position[0], s.position[1], s.position[2])
    camera.fov = s.fov
    camera.updateProjectionMatrix()
    camera.lookAt(s.target[0], s.target[1], s.target[2])
  } else {
    // shake-only: reset to base config each frame so the offset never accumulates
    camera.position.fromArray(doc.camera.position)
    if (doc.camera.focalLength && !doc.camera.fov) camera.fov = focalLengthToFov(doc.camera.focalLength)
    else camera.fov = doc.camera.fov ?? 50
    camera.updateProjectionMatrix()
    camera.lookAt(doc.camera.target[0], doc.camera.target[1], doc.camera.target[2])
  }

  if (shakes.length) {
    const off = cameraShakeOffset(shakes, t)
    camera.position.x += off[0]
    camera.position.y += off[1]
    camera.position.z += off[2]
  }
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
    const defaultLoop = anim.loop === true
    if (anim.position && trackHasKeys(anim.position)) {
      const v = sampleVec3(anim.position, t, defaultLoop)
      if (v) position = v
    }
    if (anim.target && trackHasKeys(anim.target)) {
      const v = sampleVec3(anim.target, t, defaultLoop)
      if (v) target = v
    }
    if (anim.fov && trackHasKeys(anim.fov)) {
      const v = sampleNumber(anim.fov, t, defaultLoop)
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
  /** Apply animation at time t (seconds). Returns the effective camera target. */
  applyTime: (t: number) => ApplyTimeResult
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
