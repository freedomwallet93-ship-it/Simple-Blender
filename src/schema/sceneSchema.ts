/**
 * sceneSchema.ts
 * ==============
 * The strict, well-documented JSON schema for Simple Blender Studio's
 * declarative scene format (`scene.json`).
 *
 * PHILOSOPHY
 * ----------
 * The ENTIRE 3D world — meshes, imported `.glb`/`.gltf` models, PBR
 * materials, lights, cameras and keyframe animations (position, rotation,
 * scale, opacity, camera cuts) — is described by one plain JSON document.
 * A human can author it by hand, and an AI agent can generate or mutate it
 * programmatically, then hand it to `window.StudioAPI.loadScene(json)` to
 * construct and animate the scene without any GUI interaction.
 *
 * TOP-LEVEL SHAPE
 * ---------------
 * ```jsonc
 * {
 *   "version": 1,                  // schema version (required, must be 1)
 *   "name": "My Scene",            // optional scene name
 *   "settings": { ... },           // fps, duration, resolution, background, lighting preset, fog
 *   "lights": [ ... ],             // optional explicit light rig (falls back to preset)
 *   "camera": { ... },             // main camera (required)
 *   "cameraCuts": [ ... ],         // optional hard camera cuts at given times
 *   "objects": [ ... ]             // scene objects (required, may be empty)
 * }
 * ```
 *
 * See README.md for the full prose documentation and examples.
 */

export const SCENE_VERSION = 1

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

/** XYZ triple in scene units (meters). */
export type Vec3 = [number, number, number]

/**
 * Interpolation used between a keyframe and the next one.
 * - `linear`  – straight-line lerp (default)
 * - `bezier`  – smooth ease-in/out (cubic hermite / smoothstep)
 * - `step`    – hold the left value until the next keyframe (hard cut)
 */
export type Easing = 'linear' | 'bezier' | 'step'

/** A single keyframe. `value` is a number (opacity/fov) or a Vec3 (transforms). */
export interface Keyframe {
  /** Time in seconds from the start of the animation. */
  time: number
  /** Value at this time. Must match the channel type (Vec3 for transforms, number for opacity/fov). */
  value: number | Vec3
  /** Interpolation leaving this keyframe towards the next one. Default: `linear`. */
  easing?: Easing
}

/** Keyframe tracks that can be attached to a scene object. */
export interface ObjectAnimation {
  position?: Keyframe[]
  rotation?: Keyframe[] // Euler XYZ, radians
  scale?: Keyframe[] // Vec3
  opacity?: Keyframe[] // number 0..1
}

/** Keyframe tracks that can be attached to the camera. */
export interface CameraAnimation {
  position?: Keyframe[]
  target?: Keyframe[] // look-at point
  fov?: Keyframe[] // vertical field of view, degrees
}

/** Supported primitive / asset types. */
export type ObjectType = 'box' | 'sphere' | 'cylinder' | 'cone' | 'plane' | 'torus' | 'text' | 'gltf'

/** Type-specific geometry parameters. All fields optional — sensible defaults apply. */
export interface GeometryConfig {
  // box / text
  width?: number // default 1
  height?: number // default 1
  depth?: number // box: depth (default 1) · text: extrusion depth (default 0.2)
  // sphere
  radius?: number // default 0.5 (sphere/cylinder/cone/torus base radius)
  widthSegments?: number // default 32
  heightSegments?: number // default 16
  // cylinder / cone
  radiusTop?: number // default 0.5
  radiusBottom?: number // default 0.5 (cone: 0.5)
  radialSegments?: number // default 32
  // plane
  // (uses width/height)
  // torus
  tube?: number // default 0.2
  tubularSegments?: number // default 48
  // text (type === 'text')
  text?: string // default "Text"
  size?: number // glyph height, default 1
  bevel?: boolean // default false
}

/** PBR material parameters (MeshStandardMaterial). */
export interface MaterialConfig {
  color?: string // CSS hex, default '#c9c9c9'
  roughness?: number // 0..1, default 0.55
  metalness?: number // 0..1, default 0
  opacity?: number // 0..1, default 1
  transparent?: boolean // forced true when opacity < 1
  emissive?: string // CSS hex, default '#000000'
  emissiveIntensity?: number // default 1
  wireframe?: boolean // default false
  flatShading?: boolean // default false
  side?: 'front' | 'back' | 'double' // default 'front'
}

/** A scene object. */
export interface ObjectConfig {
  /** Unique string id (required). Used by StudioAPI and keyframe tracks. */
  id: string
  type: ObjectType
  /** Display name in the outliner. Defaults to the id. */
  name?: string
  /** Optional parent object id for hierarchy. */
  parent?: string
  /** World position, default [0, 0, 0]. */
  position?: Vec3
  /** Euler rotation XYZ in radians, default [0, 0, 0]. */
  rotation?: Vec3
  /** Scale, default [1, 1, 1]. */
  scale?: Vec3
  /** Hide without deleting, default true. */
  visible?: boolean
  castShadow?: boolean // default true
  receiveShadow?: boolean // default true
  geometry?: GeometryConfig
  material?: MaterialConfig
  /** Required when `type === 'gltf'`: URL (or blob: URL) of a .glb/.gltf file. */
  src?: string
  /** Optional keyframe animation. */
  animation?: ObjectAnimation
}

export type LightingPreset = 'studio' | 'sunset' | 'cyberpunk' | 'flat'

/** A single light in the rig. */
export interface LightConfig {
  id?: string
  type: 'ambient' | 'directional' | 'point' | 'spot' | 'hemisphere'
  color?: string // default '#ffffff'
  intensity?: number // default depends on type
  position?: Vec3 // light position (directional/point/spot)
  target?: Vec3 // look-at target for directional/spot, default [0,0,0]
  castShadow?: boolean // default true for directional/spot
  angle?: number // spot cone angle (radians), default Math.PI / 6
  penumbra?: number // spot penumbra 0..1, default 0.35
  distance?: number // point/spot falloff distance, default 0 (infinite)
  groundColor?: string // hemisphere ground color
}

/** Global scene settings. */
export interface SceneSettings {
  /** Frames per second: 24 | 30 | 60 (any positive number accepted). Default 30. */
  fps?: number
  /** Animation duration in seconds. Default 5. */
  duration?: number
  /** Render output width in px (even numbers recommended for H.264). Default 1280. */
  width?: number
  /** Render output height in px. Default 720. */
  height?: number
  /** Viewport / render background color. Default '#101014'. */
  background?: string
  /** Lighting preset used when `lights` is not provided. Default 'studio'. */
  lighting?: LightingPreset
  /** Enable shadow maps. Default true. */
  shadow?: boolean
  /** Optional linear fog. */
  fog?: { color: string; near: number; far: number }
}

/** Main camera. */
export interface CameraConfig {
  id?: string
  name?: string
  position: Vec3 // required
  target: Vec3 // required look-at point
  fov?: number // vertical FOV in degrees, default 50
  focalLength?: number // alternative to fov (36mm sensor); fov wins if both given
  near?: number // default 0.1
  far?: number // default 1000
  animation?: CameraAnimation
}

/**
 * Hard camera cut: at `time` (seconds) the camera instantly snaps to these
 * values and holds until the next cut. Before the first cut the base
 * `camera` config is used.
 */
export interface CameraCut {
  time: number
  position: Vec3
  target: Vec3
  fov?: number
}

/** The root scene document. */
export interface SceneJSON {
  version: number
  name?: string
  settings?: SceneSettings
  lights?: LightConfig[]
  camera: CameraConfig
  cameraCuts?: CameraCut[]
  objects: ObjectConfig[]
}

/* ------------------------------------------------------------------ */
/* Validation                                                          */
/* ------------------------------------------------------------------ */

export interface ValidationIssue {
  /** JSON path of the offending value, e.g. `objects[2].position`. */
  path: string
  message: string
}

export interface ValidationResult {
  ok: boolean
  errors: ValidationIssue[]
  /** The parsed document (only present when ok). */
  scene?: SceneJSON
}

const isVec3 = (v: unknown): v is Vec3 =>
  Array.isArray(v) && v.length === 3 && v.every((n) => typeof n === 'number' && Number.isFinite(n))

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const OBJECT_TYPES: ObjectType[] = ['box', 'sphere', 'cylinder', 'cone', 'plane', 'torus', 'text', 'gltf']
const EASINGS: Easing[] = ['linear', 'bezier', 'step']
const PRESETS: LightingPreset[] = ['studio', 'sunset', 'cyberpunk', 'flat']

/**
 * Validate an arbitrary value as a SceneJSON document.
 * Returns every problem found (not just the first) with a JSON path, so AI
 * agents can self-correct in one shot.
 */
export function validateScene(input: unknown): ValidationResult {
  const errors: ValidationIssue[] = []
  const err = (path: string, message: string) => errors.push({ path, message })

  if (!isObj(input)) {
    return { ok: false, errors: [{ path: '', message: 'Scene must be a JSON object.' }] }
  }

  if (input.version !== SCENE_VERSION) {
    err('version', `Expected version ${SCENE_VERSION}, got ${JSON.stringify(input.version)}.`)
  }
  if (input.name !== undefined && !isStr(input.name)) err('name', 'name must be a string.')
  if (input.camera === undefined) err('camera', 'camera is required.')
  if (input.objects === undefined) err('objects', 'objects is required (may be an empty array).')
  if (input.objects !== undefined && !Array.isArray(input.objects)) err('objects', 'objects must be an array.')

  /* settings */
  const s = input.settings
  if (s !== undefined) {
    if (!isObj(s)) err('settings', 'settings must be an object.')
    else {
      if (s.fps !== undefined && (!isNum(s.fps) || s.fps <= 0)) err('settings.fps', 'fps must be a positive number.')
      if (s.duration !== undefined && (!isNum(s.duration) || s.duration <= 0)) err('settings.duration', 'duration must be a positive number (seconds).')
      if (s.width !== undefined && (!isNum(s.width) || s.width < 16)) err('settings.width', 'width must be a number >= 16.')
      if (s.height !== undefined && (!isNum(s.height) || s.height < 16)) err('settings.height', 'height must be a number >= 16.')
      if (s.background !== undefined && !isStr(s.background)) err('settings.background', 'background must be a CSS color string.')
      if (s.lighting !== undefined && !PRESETS.includes(s.lighting as LightingPreset)) {
        err('settings.lighting', `lighting must be one of: ${PRESETS.join(', ')}.`)
      }
      if (s.fog !== undefined) {
        if (!isObj(s.fog)) err('settings.fog', 'fog must be an object {color, near, far}.')
        else {
          if (!isStr(s.fog.color)) err('settings.fog.color', 'fog.color must be a string.')
          if (!isNum(s.fog.near)) err('settings.fog.near', 'fog.near must be a number.')
          if (!isNum(s.fog.far)) err('settings.fog.far', 'fog.far must be a number.')
        }
      }
    }
  }

  /* lights */
  if (input.lights !== undefined) {
    if (!Array.isArray(input.lights)) err('lights', 'lights must be an array.')
    else {
      input.lights.forEach((l, i) => {
        const p = `lights[${i}]`
        if (!isObj(l)) return err(p, 'light must be an object.')
        const types = ['ambient', 'directional', 'point', 'spot', 'hemisphere']
        if (!isStr(l.type) || !types.includes(l.type)) err(`${p}.type`, `type must be one of: ${types.join(', ')}.`)
        if (l.position !== undefined && !isVec3(l.position)) err(`${p}.position`, 'position must be [x, y, z].')
        if (l.target !== undefined && !isVec3(l.target)) err(`${p}.target`, 'target must be [x, y, z].')
        if (l.intensity !== undefined && !isNum(l.intensity)) err(`${p}.intensity`, 'intensity must be a number.')
        if (l.color !== undefined && !isStr(l.color)) err(`${p}.color`, 'color must be a CSS color string.')
      })
    }
  }

  /* camera */
  const cam = input.camera
  if (cam !== undefined) {
    if (!isObj(cam)) err('camera', 'camera must be an object.')
    else {
      if (!isVec3(cam.position)) err('camera.position', 'position must be [x, y, z].')
      if (!isVec3(cam.target)) err('camera.target', 'target must be [x, y, z].')
      if (cam.fov !== undefined && (!isNum(cam.fov) || cam.fov <= 0 || cam.fov >= 180)) err('camera.fov', 'fov must be between 0 and 180 degrees.')
      if (cam.focalLength !== undefined && (!isNum(cam.focalLength) || cam.focalLength <= 0)) err('camera.focalLength', 'focalLength must be a positive number (mm).')
      if (cam.animation !== undefined) validateCameraAnim(cam.animation, 'camera.animation', err)
    }
  }

  /* camera cuts */
  if (input.cameraCuts !== undefined) {
    if (!Array.isArray(input.cameraCuts)) err('cameraCuts', 'cameraCuts must be an array.')
    else {
      input.cameraCuts.forEach((c, i) => {
        const p = `cameraCuts[${i}]`
        if (!isObj(c)) return err(p, 'cut must be an object.')
        if (!isNum(c.time)) err(`${p}.time`, 'time must be a number (seconds).')
        if (!isVec3(c.position)) err(`${p}.position`, 'position must be [x, y, z].')
        if (!isVec3(c.target)) err(`${p}.target`, 'target must be [x, y, z].')
        if (c.fov !== undefined && !isNum(c.fov)) err(`${p}.fov`, 'fov must be a number.')
      })
    }
  }

  /* objects */
  if (Array.isArray(input.objects)) {
    const seen = new Set<string>()
    const ids = new Set<string>()
    input.objects.forEach((o, i) => {
      const p = `objects[${i}]`
      if (!isObj(o)) return err(p, 'object must be an object.')
      if (!isStr(o.id) || o.id.length === 0) err(`${p}.id`, 'id must be a non-empty string.')
      else {
        if (seen.has(o.id)) err(`${p}.id`, `duplicate id "${o.id}".`)
        seen.add(o.id)
        ids.add(o.id)
      }
      if (!isStr(o.type) || !OBJECT_TYPES.includes(o.type as ObjectType)) {
        err(`${p}.type`, `type must be one of: ${OBJECT_TYPES.join(', ')}.`)
      }
      if (o.parent !== undefined && isStr(o.parent) && !ids.has(o.parent) && o.parent !== o.id) {
        // parent may appear later in the array — checked in a second pass below
      }
      if (o.position !== undefined && !isVec3(o.position)) err(`${p}.position`, 'position must be [x, y, z].')
      if (o.rotation !== undefined && !isVec3(o.rotation)) err(`${p}.rotation`, 'rotation must be [x, y, z] radians.')
      if (o.scale !== undefined && !isVec3(o.scale)) err(`${p}.scale`, 'scale must be [x, y, z].')
      if (o.type === 'gltf' && (typeof o.src !== 'string' || !o.src)) {
        err(`${p}.src`, 'gltf objects require "src" (URL of a .glb/.gltf file).')
      }
      if (o.material !== undefined) {
        if (!isObj(o.material)) err(`${p}.material`, 'material must be an object.')
        else {
          const m = o.material
          if (m.roughness !== undefined && (!isNum(m.roughness) || m.roughness < 0 || m.roughness > 1)) err(`${p}.material.roughness`, 'roughness must be 0..1.')
          if (m.metalness !== undefined && (!isNum(m.metalness) || m.metalness < 0 || m.metalness > 1)) err(`${p}.material.metalness`, 'metalness must be 0..1.')
          if (m.opacity !== undefined && (!isNum(m.opacity) || m.opacity < 0 || m.opacity > 1)) err(`${p}.material.opacity`, 'opacity must be 0..1.')
          if (m.color !== undefined && !isStr(m.color)) err(`${p}.material.color`, 'color must be a CSS color string.')
        }
      }
      if (o.animation !== undefined) validateObjectAnim(o.animation, `${p}.animation`, err)
    })
    // second pass: parent references
    input.objects.forEach((o, i) => {
      if (isObj(o) && isStr(o.parent)) {
        if (o.parent === o.id) err(`objects[${i}].parent`, 'an object cannot be its own parent.')
        else if (!seen.has(o.parent)) err(`objects[${i}].parent`, `parent id "${o.parent}" not found among objects.`)
      }
    })
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, errors: [], scene: input as unknown as SceneJSON }
}

function validateKeyframes(kfs: unknown, path: string, expectVec: boolean, err: (p: string, m: string) => void) {
  if (!Array.isArray(kfs)) return err(path, 'track must be an array of keyframes.')
  kfs.forEach((k, i) => {
    const p = `${path}[${i}]`
    if (!isObj(k)) return err(p, 'keyframe must be an object {time, value}.')
    if (!isNum(k.time)) err(`${p}.time`, 'time must be a number (seconds).')
    if (expectVec) {
      if (!isVec3(k.value)) err(`${p}.value`, 'value must be [x, y, z].')
    } else if (!isNum(k.value)) {
      err(`${p}.value`, 'value must be a number.')
    }
    if (k.easing !== undefined && !EASINGS.includes(k.easing as Easing)) {
      err(`${p}.easing`, `easing must be one of: ${EASINGS.join(', ')}.`)
    }
  })
}

function validateObjectAnim(a: unknown, path: string, err: (p: string, m: string) => void) {
  if (!isObj(a)) return err(path, 'animation must be an object.')
  if (a.position !== undefined) validateKeyframes(a.position, `${path}.position`, true, err)
  if (a.rotation !== undefined) validateKeyframes(a.rotation, `${path}.rotation`, true, err)
  if (a.scale !== undefined) validateKeyframes(a.scale, `${path}.scale`, true, err)
  if (a.opacity !== undefined) validateKeyframes(a.opacity, `${path}.opacity`, false, err)
}

function validateCameraAnim(a: unknown, path: string, err: (p: string, m: string) => void) {
  if (!isObj(a)) return err(path, 'animation must be an object.')
  if (a.position !== undefined) validateKeyframes(a.position, `${path}.position`, true, err)
  if (a.target !== undefined) validateKeyframes(a.target, `${path}.target`, true, err)
  if (a.fov !== undefined) validateKeyframes(a.fov, `${path}.fov`, false, err)
}

/** Parse + validate JSON text. Convenience wrapper around validateScene(JSON.parse). */
export function parseScene(text: string): ValidationResult {
  try {
    return validateScene(JSON.parse(text))
  } catch (e) {
    return { ok: false, errors: [{ path: '', message: `Invalid JSON: ${(e as Error).message}` }] }
  }
}

/* ------------------------------------------------------------------ */
/* Defaults                                                            */
/* ------------------------------------------------------------------ */

/** Sensible defaults for every optional scene field. */
export function withSceneDefaults(doc: SceneJSON): Required<Pick<SceneJSON, 'version' | 'objects'>> & SceneJSON {
  const settings: SceneSettings = {
    fps: 30,
    duration: 5,
    width: 1280,
    height: 720,
    background: '#101014',
    lighting: 'studio',
    shadow: true,
    ...(doc.settings ?? {}),
  }
  return {
    ...doc,
    version: SCENE_VERSION,
    settings,
    objects: doc.objects ?? [],
  }
}

/** Create a fresh default scene (one cube, studio lighting, 5 s @ 30 fps). */
export function createDefaultScene(): SceneJSON {
  return {
    version: SCENE_VERSION,
    name: 'Untitled Scene',
    settings: {
      fps: 30,
      duration: 5,
      width: 1280,
      height: 720,
      background: '#101014',
      lighting: 'studio',
      shadow: true,
    },
    camera: {
      position: [7, 5, 9],
      target: [0, 0.6, 0],
      fov: 50,
    },
    objects: [
      {
        id: 'cube',
        type: 'box',
        name: 'Cube',
        position: [0, 0.5, 0],
        material: { color: '#c9c9c9', roughness: 0.5, metalness: 0.1 },
      },
    ],
  }
}
