/**
 * sceneSchema.ts
 * ==============
 * The strict, well-documented JSON schema for Simple Blender Studio's
 * declarative scene format (`scene.json`).
 *
 * PHILOSOPHY
 * ----------
 * The ENTIRE 3D world — meshes, imported `.glb`/`.gltf` models, PBR/toon
 * materials, lights, cameras, keyframe animations, procedural drivers,
 * explainer overlays, captions and audio — is described by one plain JSON
 * document. A human can author it by hand, and an AI agent can generate or
 * mutate it programmatically, then hand it to `window.StudioAPI.loadScene(json)`
 * to construct and animate the scene without any GUI interaction.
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
 *   "overlays": [ ... ],           // optional 2D explainer HUD (callouts, steps, timer, pointer)
 *   "captions": { ... },           // optional word-timed captions
 *   "audio": [ ... ],              // optional audio tracks (muxed by the CLI renderer)
 *   "objects": [ ... ]             // scene objects (required, may be empty)
 * }
 * ```
 *
 * See README.md ("AI Agent Quickstart") for prose documentation & examples.
 */

export const SCENE_VERSION = 1

/* ------------------------------------------------------------------ */
/* Primitives                                                          */
/* ------------------------------------------------------------------ */

/** XYZ triple in scene units (meters). */
export type Vec3 = [number, number, number]

/** 2D point pair (used by `extrude` polygons). */
export type Point2 = [number, number]

/**
 * Interpolation used between a keyframe and the next one.
 * - `linear`  – straight-line lerp (default)
 * - `bezier`  – smooth ease-in/out (cubic hermite / smoothstep)
 * - `step`    – hold the left value until the next keyframe (hard cut)
 */
export type Easing = 'linear' | 'bezier' | 'step'

/** A single keyframe. `value` is a number (opacity/progress/fov…) or a Vec3. */
export interface Keyframe {
  /** Time in seconds from the start of the animation. */
  time: number
  /** Value at this time. Must match the channel type (Vec3 for transforms, number for scalars). */
  value: number | Vec3
  /** Interpolation leaving this keyframe towards the next one. Default: `linear`. */
  easing?: Easing
}

/**
 * A keyframe track: either a plain array (no looping) or an object with an
 * optional `loop: true` flag. When looping, time wraps inside
 * `[first.time, last.time)` so a 2-second cycle can repeat across a
 * 45-second timeline without duplicating keyframes.
 */
export type Track<T extends Keyframe = Keyframe> = T[] | { keyframes: T[]; loop?: boolean }

/** Normalize any track shape to `{ keyframes, loop }`. */
export function unwrapTrack(track: Track | undefined | null): { keyframes: Keyframe[]; loop: boolean } {
  if (!track) return { keyframes: [], loop: false }
  if (Array.isArray(track)) return { keyframes: track, loop: false }
  return { keyframes: track.keyframes ?? [], loop: track.loop === true }
}

/** Keyframe tracks attachable to a scene object. */
export interface ObjectAnimation {
  position?: Track
  rotation?: Track // Euler XYZ, radians
  scale?: Track // Vec3
  opacity?: Track // number 0..1
  progress?: Track // number 0..1 — dashedArc reveal
  ghost?: Track // number 0..1 — X-ray dissolve
  clip?: Track // number — clipping plane constant
  /** Default loop flag applied to every channel of this object that doesn't set its own. */
  loop?: boolean
}

/** Keyframe tracks attachable to the camera. */
export interface CameraAnimation {
  position?: Track
  target?: Track // look-at point
  fov?: Track // vertical field of view, degrees
  loop?: boolean
}

/* ------------------------------------------------------------------ */
/* Procedural drivers (anti-keyframe-bloat)                            */
/* ------------------------------------------------------------------ */

export type SpinDriver = { type: 'spin'; axis: 'x' | 'y' | 'z'; speed: number } // radians/second, additive
export type OscillateDriver = {
  type: 'oscillate'
  prop: 'position' | 'rotation' | 'scale'
  axis: 'x' | 'y' | 'z'
  amp: number
  freq: number // Hz
  phase?: number // radians
}
export type OrbitDriver = {
  type: 'orbit'
  center: Vec3
  radius: number
  speed: number // radians/second
  axis?: 'y' | 'z' // orbit plane: 'y' = XZ plane (default), 'z' = XY plane
  phase?: number // radians
}
export type BounceDriver = { type: 'bounce'; amp: number; freq: number; axis?: 'x' | 'y' | 'z'; phase?: number }

/**
 * Lightweight procedural motion evaluated deterministically at time `t`
 * (no physics, no per-frame state) — replaces hundreds of keyframes.
 *
 * - `spin`      → rotation[axis] += speed * t (additive over keyframes)
 * - `oscillate` → adds amp * sin(2π·freq·t + phase) to prop[axis]
 * - `orbit`     → sets position ABSOLUTELY around center (overrides position keys)
 * - `bounce`    → adds amp * |sin(π·(freq·t + phase))| hops to position[axis]
 */
export type FollowPathDriver = {
  type: 'followPath'
  /** Catmull-Rom control points (>= 2). Pure-TS interpolation, no three.js. */
  points: Vec3[]
  /** Seconds for one full traversal. */
  duration: number
  /** Wrap time after reaching the end. Default true. */
  loop?: boolean
  /** Align +Z to the path tangent (vehicles, blood cells, camera rails). */
  orient?: boolean
}

export type Driver = SpinDriver | OscillateDriver | OrbitDriver | BounceDriver | FollowPathDriver

/* ------------------------------------------------------------------ */
/* Constraints                                                         */
/* ------------------------------------------------------------------ */

/** Aim an object's +Z axis at another object's current world position. */
export type LookAtConstraint = { type: 'lookAt'; targetId: string }
/**
 * Rotate around `offset` (local space) instead of the object's origin —
 * hinged doors, arms and flaps. `position` stays the authored origin.
 */
export type PivotConstraint = { type: 'pivot'; offset: Vec3 }

export type Constraint = LookAtConstraint | PivotConstraint

/* ------------------------------------------------------------------ */
/* Objects                                                             */
/* ------------------------------------------------------------------ */

/**
 * Supported primitive / asset types.
 *
 * Explainer-focused additions: `arrow`, `dashedArc`, `extrude`, `emitter`.
 */
export type ObjectType =
  | 'box'
  | 'sphere'
  | 'cylinder'
  | 'cone'
  | 'plane'
  | 'torus'
  | 'text'
  | 'gltf'
  | 'arrow'
  | 'dashedArc'
  | 'extrude'
  | 'emitter'

/** Type-specific geometry parameters. All fields optional — sensible defaults apply. */
export interface GeometryConfig {
  // box / text
  width?: number // default 1
  height?: number // default 1
  depth?: number // box: depth (default 1) · text: extrusion depth (default 0.2) · extrude: depth (default 0.2)
  // sphere / cone / torus base radius
  radius?: number // default 0.5
  widthSegments?: number // default 32
  heightSegments?: number // default 16
  // cylinder
  radiusTop?: number // default 0.5
  radiusBottom?: number // default 0.5
  radialSegments?: number // default 32
  // plane (uses width/height)
  // torus
  tube?: number // default 0.2
  tubularSegments?: number // default 48
  // text (type === 'text')
  text?: string // default "Text"
  size?: number // text: glyph height (default 1) · emitter: spawn shape size (default 0.2)
  bevel?: boolean // default false
  // arrow (type === 'arrow') — geometry points along +Z so lookAt aims it naturally
  length?: number // total length, default 1
  shaftRadius?: number // default 0.05
  headLength?: number // default 0.3
  headRadius?: number // default 0.12
  // dashedArc (type === 'dashedArc') — curved dashed bezier between two points
  from?: Vec3 // default [-2, 0, 0]
  to?: Vec3 // default [2, 0, 0]
  arcHeight?: number // vertical bulge, default 1.5
  dashes?: number // default 16
  colorA?: string // alternating dash color A, default '#ffffff'
  colorB?: string // alternating dash color B, default '#ff7a1a'
  progress?: number // 0..1 reveal, default 1 (animatable via `progress` channel)
  // extrude (type === 'extrude') — 2D polygon extruded along Z
  points?: Point2[] // required, e.g. [[0,0],[2,0],[2,1]]
  // emitter (type === 'emitter') — deterministic instanced particles
  count?: number // default 120
  shape?: 'point' | 'sphere' | 'box' // spawn shape, default 'point'
  particleSize?: number // particle radius, default 0.08
  velocity?: Vec3 // base velocity (direction × speed), default [0, 2, 0]
  spread?: number // direction jitter 0..1, default 0.4
  gravity?: number // m/s² (down), default -4.9 (0 = weightless)
  colorStart?: string // default '#ffd54a'
  colorEnd?: string // default '#ff4a2d'
  lifetime?: number // seconds per particle, default 1.2
  seed?: number // deterministic seed, default 1
}

/** Inverted-hull outline (cartoon look). */
export interface OutlineConfig {
  color?: string // default '#101014'
  thickness?: number // world units, default 0.02
}

/** Local/world cutaway plane. */
export interface ClippingPlaneConfig {
  normal: Vec3 // plane normal (world space by default)
  constant: number // signed distance offset
  space?: 'world' | 'local' // 'local' follows the object's transform (default 'world')
  /** Solid cross-section cap color (stencil). Omitted = hollow cut. */
  capColor?: string
}

/**
 * Material parameters. Standard is a MeshStandardMaterial (PBR);
 * `shading: "toon"` switches to MeshToonMaterial for a cartoon look.
 */
export interface MaterialConfig {
  color?: string // CSS hex, default '#c9c9c9'
  roughness?: number // 0..1, standard only, default 0.55
  metalness?: number // 0..1, standard only, default 0
  opacity?: number // 0..1, default 1
  transparent?: boolean // forced true when opacity < 1
  emissive?: string // CSS hex, default '#000000'
  emissiveIntensity?: number // default 1
  wireframe?: boolean // default false
  flatShading?: boolean // default false
  side?: 'front' | 'back' | 'double' // default 'front'
  /** 'standard' (default) | 'toon' — MeshToonMaterial + gradient ramp. */
  shading?: 'standard' | 'toon'
  /** Inverted-hull cartoon outline. */
  outline?: OutlineConfig
  /** 0..1 X-ray dissolve into a translucent cyan wireframe (animatable `ghost` channel). */
  ghost?: number
  /** Cutaway clipping plane (constant animatable via `clip` channel). */
  clippingPlane?: ClippingPlaneConfig
}

/** A scene object. */
/** One entry of an object's `animationSequence`. */
export interface SequenceEntryConfig {
  /** Clip name (embedded, or a preset clip file such as "walk"). */
  clip: string
  /** Segment start on the master timeline, seconds. */
  start: number
  /** Segment end on the master timeline, seconds (must be > start). */
  end: number
  /** Playback speed multiplier (> 0, default 1). */
  speed?: number
  /** Fade-in ramp length in seconds at the segment start (default 0). */
  fadeIn?: number
  /** Loop the clip inside the segment (default true; false clamps at clip end). */
  loop?: boolean
}

/** Composition of two clips: lower-body tracks from one, upper-body from the other. */
export interface ComposeClipConfig {
  /** Clip providing pelvis/legs (e.g. "walk"). */
  lower: string
  /** Clip providing arms/spine/head (e.g. "idle-talking"). */
  upper: string
  /** Bone that starts the upper body (default "spine"). */
  splitBone?: string
  /** Name for the composed clip (default "__composed__"). */
  name?: string
}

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
  /** Required when `type === 'gltf'`: URL (or blob:/data: URL) of a .glb/.gltf file. */
  src?: string
  /* --- glTF auto-fit / animation (type === 'gltf') --- */
  /** Extract a single named sub-object from a multi-model pack. */
  nodeName?: string
  /** Normalize the model so its bounding-box height equals this (meters). */
  targetHeight?: number
  /** Drop the model so its lowest point sits exactly on y = 0. Default false. */
  autoGround?: boolean
  /** Euler XYZ applied before fit/grounding — for Z-up model packs. */
  preRotation?: Vec3
  /** Embedded animation clip to play: clip name (string) or index (number). Default: first clip. */
  clip?: string | number
  /** Playback speed multiplier for `clip`. Default 1. */
  clipSpeed?: number
  /** Per-node keyframe animation INSIDE a loaded .glb (spin wheels, open visors…). */
  nodeAnimations?: Record<string, { position?: Track; rotation?: Track; scale?: Track; loop?: boolean }>
  /** Bundled character preset (e.g. "human") — loads public/assets/<preset>/model.glb. */
  preset?: string
  /** Retarget animation clips onto this model's skeleton (Mesh2Motion automap). */
  retargetFrom?: boolean
  /** Deterministic clip sequence on the master timeline (absolute seconds). */
  animationSequence?: SequenceEntryConfig[]
  /** Compose one clip from a lower-body and an upper-body clip (Mesh2Motion composer). */
  composeClip?: ComposeClipConfig
  /** Optional keyframe animation. */
  animation?: ObjectAnimation
  /** Procedural motion rules evaluated at t (deterministic, no keyframe bloat). */
  drivers?: Driver[]
  /** Structural constraints: lookAt / pivot (hinge). */
  constraints?: Constraint[]
}

/* ------------------------------------------------------------------ */
/* Lights & settings                                                   */
/* ------------------------------------------------------------------ */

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
  /** Tone mapping. Default 'aces' (filmic, exposure below). */
  toneMapping?: 'aces' | 'none'
  /** ACES exposure. Default 1.08. */
  toneMappingExposure?: number
  /** Offline procedural studio IBL (RoomEnvironment). Default true. */
  environment?: boolean
  /** Optional bloom post-FX (glowing arcs, energy). Omitted = off. */
  bloom?: { strength?: number; radius?: number; threshold?: number }
}

/* ------------------------------------------------------------------ */
/* Camera                                                              */
/* ------------------------------------------------------------------ */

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
  /** Constraints — `{ "type": "lookAt", "targetId": "..." }` keeps the camera aimed at a moving object. */
  constraints?: LookAtConstraint[]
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

/* ------------------------------------------------------------------ */
/* Explainer HUD: overlays, captions, audio                            */
/* ------------------------------------------------------------------ */

export interface OverlayBase {
  id?: string
  /** Show from this time (seconds). Default 0. */
  start?: number
  /** Hide after this time (seconds). Default: scene duration. */
  end?: number
  /** Position as [xPercent, yPercent] — README alias; overrides xPercent/yPercent fields. */
  anchor?: [number, number]
}

/** Top/upper-third pill label. */
export interface CalloutPillOverlay extends OverlayBase {
  type: 'calloutPill'
  text: string
  xPercent?: number // default 50 (centered)
  yPercent?: number // default 14 (upper third)
  color?: string // text color, default '#ffffff'
  background?: string // pill background, default 'rgba(255,122,26,0.92)'
}

/** Bottom numbered step banner. */
export interface StepBannerOverlay extends OverlayBase {
  type: 'stepBanner'
  step: number // displayed as "STEP n"
  text: string
  yPercent?: number // default 88
}

/** Elapsed / countdown timer. */
export interface TimerOverlay extends OverlayBase {
  type: 'timer'
  label?: string // e.g. "ELAPSED"
  countUp?: boolean // default true (false = counts down to `to`)
  from?: number // default 0
  to?: number // default scene duration
  yPercent?: number // default 8
}

/** Arrow that points at a screen coordinate OR a 3D object (auto-projected every frame). */
export interface PointerArrowOverlay extends OverlayBase {
  type: 'pointerArrow'
  /** Screen-space start point in percent of viewport. Default [18, 72]. */
  from?: [number, number]
  /** Screen-space target in percent of viewport (use EITHER this or targetObjectId). */
  to?: [number, number]
  /** 3D object id — its world position is projected to screen space each frame. */
  targetObjectId?: string
  text?: string
  color?: string // default '#ffd54a'
}

export type Overlay = CalloutPillOverlay | StepBannerOverlay | TimerOverlay | PointerArrowOverlay

/** Word-timed captions in the safe lower-middle band. */
export interface Captions {
  words: { text: string; start: number; end: number }[]
  style?: {
    highlightColor?: string // default '#ffd54a'
    fontSize?: number // px at 1080p reference, default 64
    yPercent?: number // default 78 (safe lower-middle band)
  }
}

/** One audio track. Muxed into the final MP4 by the headless CLI when ffmpeg is available. */
export interface AudioTrack {
  /** URL or local file path (resolved relative to the scene.json). */
  src: string
  /** Scene time (seconds) when this track starts. Default 0. */
  start?: number
  /** 0..1 gain. Default 1. */
  volume?: number
}

/* ------------------------------------------------------------------ */
/* Root document                                                       */
/* ------------------------------------------------------------------ */

/** The root scene document. */
export interface CameraShake {
  /** When the shake starts (seconds). */
  time: number
  /** How long it lasts (seconds). */
  duration: number
  /** Max offset in world units. Default 0.02. */
  intensity?: number
}

export interface SceneJSON {
  version: number
  name?: string
  settings?: SceneSettings
  lights?: LightConfig[]
  camera: CameraConfig
  cameraCuts?: CameraCut[]
  /** Deterministic screen-shake bursts (port of Mesh2Motion CameraShake). */
  cameraShakes?: CameraShake[]
  overlays?: Overlay[]
  captions?: Captions
  audio?: AudioTrack[]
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

const isPoint2 = (v: unknown): v is Point2 =>
  Array.isArray(v) && v.length === 2 && v.every((n) => typeof n === 'number' && Number.isFinite(n))

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const isStr = (v: unknown): v is string => typeof v === 'string'
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

const OBJECT_TYPES: ObjectType[] = [
  'box',
  'sphere',
  'cylinder',
  'cone',
  'plane',
  'torus',
  'text',
  'gltf',
  'arrow',
  'dashedArc',
  'extrude',
  'emitter',
]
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
      if (s.toneMapping !== undefined && !['aces', 'none'].includes(s.toneMapping as string)) {
        err('settings.toneMapping', 'toneMapping must be aces | none.')
      }
      if (s.toneMappingExposure !== undefined && (!isNum(s.toneMappingExposure) || s.toneMappingExposure <= 0)) {
        err('settings.toneMappingExposure', 'toneMappingExposure must be a positive number.')
      }
      if (s.environment !== undefined && typeof s.environment !== 'boolean') {
        err('settings.environment', 'environment must be a boolean.')
      }
      if (s.bloom !== undefined) {
        if (!isObj(s.bloom)) err('settings.bloom', 'bloom must be { strength?, radius?, threshold? }.')
        else {
          for (const k of ['strength', 'radius', 'threshold'] as const) {
            const v = (s.bloom as Record<string, unknown>)[k]
            if (v !== undefined && (!isNum(v) || (k !== 'threshold' && (v as number) < 0))) {
              err(`settings.bloom.${k}`, `${k} must be a number${k === 'threshold' ? '' : ' >= 0'}.`)
            }
          }
        }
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
      if (cam.animation !== undefined) validateAnim(cam.animation, 'camera.animation', ['position', 'target', 'fov'], err)
      if (cam.constraints !== undefined) {
        if (!Array.isArray(cam.constraints)) err('camera.constraints', 'constraints must be an array.')
        else
          cam.constraints.forEach((c, i) => {
            if (!isObj(c) || c.type !== 'lookAt' || !isStr(c.targetId)) {
              err(`camera.constraints[${i}]`, 'camera constraints must be { type: "lookAt", targetId }.')
            }
          })
      }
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

  /* overlays */
  if (input.overlays !== undefined) {
    if (!Array.isArray(input.overlays)) err('overlays', 'overlays must be an array.')
    else {
      // cross-ref: pointerArrow targetObjectId must exist among objects
      const objIds = new Set<string>()
      if (Array.isArray(input.objects)) {
        for (const o of input.objects) if (isObj(o) && isStr(o.id)) objIds.add(o.id)
      }
      input.overlays.forEach((o, i) => {
        const p = `overlays[${i}]`
        if (!isObj(o)) return err(p, 'overlay must be an object.')
        const types = ['calloutPill', 'stepBanner', 'timer', 'pointerArrow']
        if (!isStr(o.type) || !types.includes(o.type)) return err(`${p}.type`, `type must be one of: ${types.join(', ')}.`)
        if (o.start !== undefined && !isNum(o.start)) err(`${p}.start`, 'start must be a number (seconds).')
        if (o.end !== undefined && !isNum(o.end)) err(`${p}.end`, 'end must be a number (seconds).')
        if (o.anchor !== undefined && !(Array.isArray(o.anchor) && o.anchor.length === 2 && o.anchor.every(isNum))) {
          err(`${p}.anchor`, 'anchor must be [xPercent, yPercent].')
        }
        if (o.type === 'calloutPill' && !isStr(o.text)) err(`${p}.text`, 'text is required for calloutPill.')
        if (o.type === 'stepBanner') {
          if (!isNum(o.step)) err(`${p}.step`, 'step must be a number.')
          if (!isStr(o.text)) err(`${p}.text`, 'text is required for stepBanner.')
        }
        if (o.type === 'pointerArrow') {
          if (o.to !== undefined && !(Array.isArray(o.to) && o.to.length === 2 && o.to.every(isNum))) {
            err(`${p}.to`, 'to must be [xPercent, yPercent].')
          }
          if (o.targetObjectId !== undefined && !isStr(o.targetObjectId)) err(`${p}.targetObjectId`, 'targetObjectId must be a string id.')
          else if (o.targetObjectId !== undefined && !objIds.has(o.targetObjectId)) {
            err(`${p}.targetObjectId`, `targetObjectId "${o.targetObjectId}" not found among objects.`)
          }
          if (o.from !== undefined && !(Array.isArray(o.from) && o.from.length === 2 && o.from.every(isNum))) {
            err(`${p}.from`, 'from must be [xPercent, yPercent].')
          }
        }
      })
    }
  }

  /* camera shakes */
  if (input.cameraShakes !== undefined) {
    if (!Array.isArray(input.cameraShakes)) err('cameraShakes', 'cameraShakes must be an array.')
    else
      input.cameraShakes.forEach((sh, i) => {
        const p = `cameraShakes[${i}]`
        if (!isObj(sh)) return err(p, 'cameraShake must be { time, duration, intensity? }.')
        if (!isNum(sh.time) || sh.time < 0) err(`${p}.time`, 'time must be >= 0 (seconds).')
        if (!isNum(sh.duration) || sh.duration <= 0) err(`${p}.duration`, 'duration must be > 0 (seconds).')
        if (sh.intensity !== undefined && (!isNum(sh.intensity) || sh.intensity < 0)) err(`${p}.intensity`, 'intensity must be >= 0.')
      })
  }

  /* captions */
  if (input.captions !== undefined) {
    const c = input.captions
    if (!isObj(c)) err('captions', 'captions must be an object { words: [...] }.')
    else {
      if (!Array.isArray(c.words)) err('captions.words', 'words must be an array.')
      else
        c.words.forEach((w, i) => {
          const p = `captions.words[${i}]`
          if (!isObj(w)) return err(p, 'word must be an object {text, start, end}.')
          if (!isStr(w.text)) err(`${p}.text`, 'text must be a string.')
          if (!isNum(w.start)) err(`${p}.start`, 'start must be a number.')
          if (!isNum(w.end)) err(`${p}.end`, 'end must be a number.')
        })
      if (c.style !== undefined && !isObj(c.style)) err('captions.style', 'style must be an object.')
    }
  }

  /* audio */
  if (input.audio !== undefined) {
    if (!Array.isArray(input.audio)) err('audio', 'audio must be an array.')
    else
      input.audio.forEach((a, i) => {
        const p = `audio[${i}]`
        if (!isObj(a)) return err(p, 'audio entry must be an object.')
        if (!isStr(a.src) || !a.src) err(`${p}.src`, 'src is required (URL or local path).')
        if (a.start !== undefined && !isNum(a.start)) err(`${p}.start`, 'start must be a number (seconds).')
        if (a.volume !== undefined && (!isNum(a.volume) || a.volume < 0)) err(`${p}.volume`, 'volume must be a number >= 0.')
      })
  }

  /* objects */
  if (Array.isArray(input.objects)) {
    const seen = new Set<string>()
    input.objects.forEach((o, i) => {
      const p = `objects[${i}]`
      if (!isObj(o)) return err(p, 'object must be an object.')
      if (!isStr(o.id) || o.id.length === 0) err(`${p}.id`, 'id must be a non-empty string.')
      else {
        if (seen.has(o.id)) err(`${p}.id`, `duplicate id "${o.id}".`)
        seen.add(o.id)
      }
      if (!isStr(o.type) || !OBJECT_TYPES.includes(o.type as ObjectType)) {
        err(`${p}.type`, `type must be one of: ${OBJECT_TYPES.join(', ')}.`)
      }
      if (o.position !== undefined && !isVec3(o.position)) err(`${p}.position`, 'position must be [x, y, z].')
      if (o.rotation !== undefined && !isVec3(o.rotation)) err(`${p}.rotation`, 'rotation must be [x, y, z] radians.')
      if (o.scale !== undefined && !isVec3(o.scale)) err(`${p}.scale`, 'scale must be [x, y, z].')
      if (o.type === 'gltf' && (typeof o.src !== 'string' || !o.src) && (typeof o.preset !== 'string' || !o.preset)) {
        err(`${p}.src`, 'gltf objects require "src" (URL of a .glb/.gltf file) or a "preset".')
      }
      if (o.type === 'extrude') {
        const g = isObj(o.geometry) ? o.geometry : undefined
        if (!g || !Array.isArray(g.points) || g.points.length < 3 || !g.points.every(isPoint2)) {
          err(`${p}.geometry.points`, 'extrude requires points: [[x,y], …] with at least 3 vertices.')
        }
      }
      if (o.type === 'dashedArc') {
        const g = isObj(o.geometry) ? o.geometry : undefined
        if (g?.from !== undefined && !isVec3(g.from)) err(`${p}.geometry.from`, 'from must be [x, y, z].')
        if (g?.to !== undefined && !isVec3(g.to)) err(`${p}.geometry.to`, 'to must be [x, y, z].')
        if (g?.arcHeight !== undefined && !isNum(g.arcHeight)) err(`${p}.geometry.arcHeight`, 'arcHeight must be a number.')
        if (g?.progress !== undefined && (!isNum(g.progress) || g.progress < 0 || g.progress > 1)) {
          err(`${p}.geometry.progress`, 'progress must be 0..1.')
        }
      }
      if (o.type === 'emitter') {
        const g = isObj(o.geometry) ? o.geometry : undefined
        if (g) {
          if (g.count !== undefined && (!isNum(g.count) || g.count < 1)) err(`${p}.geometry.count`, 'count must be >= 1.')
          if (g.lifetime !== undefined && (!isNum(g.lifetime) || g.lifetime <= 0)) err(`${p}.geometry.lifetime`, 'lifetime must be > 0.')
          if (g.velocity !== undefined && !isVec3(g.velocity)) err(`${p}.geometry.velocity`, 'velocity must be [x, y, z].')
          if (g.shape !== undefined && !['point', 'sphere', 'box'].includes(g.shape as string)) {
            err(`${p}.geometry.shape`, 'shape must be point | sphere | box.')
          }
        }
      }
      if (o.material !== undefined) {
        if (!isObj(o.material)) err(`${p}.material`, 'material must be an object.')
        else {
          const m = o.material
          if (m.roughness !== undefined && (!isNum(m.roughness) || m.roughness < 0 || m.roughness > 1)) err(`${p}.material.roughness`, 'roughness must be 0..1.')
          if (m.metalness !== undefined && (!isNum(m.metalness) || m.metalness < 0 || m.metalness > 1)) err(`${p}.material.metalness`, 'metalness must be 0..1.')
          if (m.opacity !== undefined && (!isNum(m.opacity) || m.opacity < 0 || m.opacity > 1)) err(`${p}.material.opacity`, 'opacity must be 0..1.')
          if (m.color !== undefined && !isStr(m.color)) err(`${p}.material.color`, 'color must be a CSS color string.')
          if (m.shading !== undefined && !['standard', 'toon'].includes(m.shading as string)) {
            err(`${p}.material.shading`, 'shading must be standard | toon.')
          }
          if (m.ghost !== undefined && (!isNum(m.ghost) || m.ghost < 0 || m.ghost > 1)) err(`${p}.material.ghost`, 'ghost must be 0..1.')
          if (m.outline !== undefined) {
            if (!isObj(m.outline)) err(`${p}.material.outline`, 'outline must be { color?, thickness? }.')
            else if (m.outline.thickness !== undefined && (!isNum(m.outline.thickness) || m.outline.thickness < 0)) {
              err(`${p}.material.outline.thickness`, 'thickness must be >= 0.')
            }
          }
          if (m.clippingPlane !== undefined) {
            const cp = m.clippingPlane
            if (!isObj(cp) || !isVec3(cp.normal) || !isNum(cp.constant)) {
              err(`${p}.material.clippingPlane`, 'clippingPlane must be { normal: [x,y,z], constant: number, space?, capColor? }.')
            } else if (cp.capColor !== undefined && !isStr(cp.capColor)) {
              err(`${p}.material.clippingPlane.capColor`, 'capColor must be a CSS color string.')
            } else if (cp.space !== undefined && !['world', 'local'].includes(cp.space as string)) {
              err(`${p}.material.clippingPlane.space`, 'space must be world | local.')
            }
          }
        }
      }
      if (o.animation !== undefined) validateAnim(o.animation, `${p}.animation`, ['position', 'rotation', 'scale', 'opacity', 'progress', 'ghost', 'clip'], err)
      if (o.preset !== undefined && (typeof o.preset !== 'string' || o.preset.trim() === '')) {
        err(`${p}.preset`, 'preset must be a non-empty string.')
      }
      if (o.retargetFrom !== undefined && typeof o.retargetFrom !== 'boolean') {
        err(`${p}.retargetFrom`, 'retargetFrom must be a boolean.')
      }
      if (o.animationSequence !== undefined) {
        if (!Array.isArray(o.animationSequence)) {
          err(`${p}.animationSequence`, 'animationSequence must be an array.')
        } else {
          o.animationSequence.forEach((entry: any, j: number) => {
            const sp = `${p}.animationSequence[${j}]`
            if (typeof entry?.clip !== 'string' || entry.clip.trim() === '') {
              err(`${sp}.clip`, 'clip must be a non-empty string.')
            }
            for (const k of ['start', 'end'] as const) {
              if (typeof entry?.[k] !== 'number' || !isFinite(entry[k])) {
                err(`${sp}.${k}`, `${k} must be a finite number.`)
              }
            }
            if (typeof entry?.start === 'number' && typeof entry?.end === 'number' && entry.end <= entry.start) {
              err(`${sp}.end`, 'end must be greater than start.')
            }
            if (entry?.speed !== undefined && (typeof entry.speed !== 'number' || !(entry.speed > 0))) {
              err(`${sp}.speed`, 'speed must be a number > 0.')
            }
            if (entry?.fadeIn !== undefined && (typeof entry.fadeIn !== 'number' || entry.fadeIn < 0)) {
              err(`${sp}.fadeIn`, 'fadeIn must be a number >= 0.')
            }
            if (entry?.loop !== undefined && typeof entry.loop !== 'boolean') {
              err(`${sp}.loop`, 'loop must be a boolean.')
            }
          })
        }
      }
      if (o.composeClip !== undefined) {
        const cc = o.composeClip as any
        if (typeof cc?.lower !== 'string' || cc.lower.trim() === '' || typeof cc?.upper !== 'string' || cc.upper.trim() === '') {
          err(`${p}.composeClip`, 'composeClip needs non-empty "lower" and "upper" clip names.')
        }
        if (cc?.splitBone !== undefined && (typeof cc.splitBone !== 'string' || cc.splitBone.trim() === '')) {
          err(`${p}.composeClip.splitBone`, 'splitBone must be a non-empty string.')
        }
      }

      if (o.nodeAnimations !== undefined) {
        if (!isObj(o.nodeAnimations)) err(`${p}.nodeAnimations`, 'nodeAnimations must be an object keyed by child node name.')
        else {
          for (const [nodeName, tracks] of Object.entries(o.nodeAnimations as Record<string, unknown>)) {
            const np = `${p}.nodeAnimations.${nodeName}`
            if (!isObj(tracks)) {
              err(np, 'must be { position?, rotation?, scale?, loop? }.')
              continue
            }
            if (tracks.loop !== undefined && typeof tracks.loop !== 'boolean') err(`${np}.loop`, 'loop must be a boolean.')
            for (const ch of ['position', 'rotation', 'scale'] as const) {
              const v = (tracks as Record<string, unknown>)[ch]
              if (v === undefined) continue
              if (Array.isArray(v)) validateKeyframes(v, `${np}.${ch}`, true, err)
              else if (isObj(v)) {
                if (v.loop !== undefined && typeof v.loop !== 'boolean') err(`${np}.${ch}.loop`, 'loop must be a boolean.')
                validateKeyframes(v.keyframes, `${np}.${ch}.keyframes`, true, err)
              } else err(`${np}.${ch}`, 'track must be an array or { keyframes, loop }.')
            }
          }
        }
      }
      if (o.drivers !== undefined) validateDrivers(o.drivers, `${p}.drivers`, err)
      if (o.constraints !== undefined) validateConstraints(o.constraints, `${p}.constraints`, err)
      if (o.clipSpeed !== undefined && (!isNum(o.clipSpeed) || o.clipSpeed <= 0)) err(`${p}.clipSpeed`, 'clipSpeed must be > 0.')
      if (o.targetHeight !== undefined && (!isNum(o.targetHeight) || o.targetHeight <= 0)) err(`${p}.targetHeight`, 'targetHeight must be > 0.')
    })
    // second pass: parent references
    input.objects.forEach((o, i) => {
      if (isObj(o) && isStr(o.parent)) {
        if (o.parent === o.id) err(`objects[${i}].parent`, 'an object cannot be its own parent.')
        else if (!seen.has(o.parent)) err(`objects[${i}].parent`, `parent id "${o.parent}" not found among objects.`)
      }
    })
    // lookAt target references (objects + camera)
    const checkLookAt = (c: unknown, path: string) => {
      if (isObj(c) && c.type === 'lookAt' && isStr(c.targetId) && !seen.has(c.targetId)) {
        err(path, `lookAt targetId "${c.targetId}" not found among objects.`)
      }
    }
    input.objects.forEach((o, i) => {
      if (isObj(o) && Array.isArray(o.constraints)) {
        o.constraints.forEach((c, j) => checkLookAt(c, `objects[${i}].constraints[${j}].targetId`))
      }
    })
    if (isObj(cam) && Array.isArray(cam.constraints)) {
      cam.constraints.forEach((c, j) => checkLookAt(c, `camera.constraints[${j}].targetId`))
    }
  }

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, errors: [], scene: input as unknown as SceneJSON }
}

function validateKeyframes(kfs: unknown, path: string, expectVec: boolean, err: (p: string, m: string) => void) {
  if (!Array.isArray(kfs)) return err(path, 'track must be an array of keyframes (or { keyframes, loop }).')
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

const VEC_CHANNELS = new Set(['position', 'rotation', 'scale', 'target'])

function validateAnim(a: unknown, path: string, channels: string[], err: (p: string, m: string) => void) {
  if (!isObj(a)) return err(path, 'animation must be an object.')
  if (a.loop !== undefined && typeof a.loop !== 'boolean') err(`${path}.loop`, 'loop must be a boolean.')
  // typo protection: flag unknown channel names (e.g. "velocty", "rotaton")
  for (const key of Object.keys(a)) {
    if (key === 'loop' || channels.includes(key)) continue
    err(`${path}.${key}`, `Unknown animation channel "${key}". Allowed: ${channels.join(', ')}.`)
  }
  for (const ch of channels) {
    const v = (a as Record<string, unknown>)[ch]
    if (v === undefined) continue
    const trackPath = `${path}.${ch}`
    // plain array or { keyframes, loop }
    if (Array.isArray(v)) {
      validateKeyframes(v, trackPath, VEC_CHANNELS.has(ch), err)
    } else if (isObj(v)) {
      if (v.loop !== undefined && typeof v.loop !== 'boolean') err(`${trackPath}.loop`, 'loop must be a boolean.')
      validateKeyframes(v.keyframes, `${trackPath}.keyframes`, VEC_CHANNELS.has(ch), err)
    } else {
      err(trackPath, 'track must be an array or { keyframes, loop }.')
    }
  }
}

function validateDrivers(drivers: unknown, path: string, err: (p: string, m: string) => void) {
  if (!Array.isArray(drivers)) return err(path, 'drivers must be an array.')
  drivers.forEach((d, i) => {
    const p = `${path}[${i}]`
    if (!isObj(d)) return err(p, 'driver must be an object.')
    switch (d.type) {
      case 'spin':
        if (!['x', 'y', 'z'].includes(d.axis as string)) err(`${p}.axis`, 'axis must be x | y | z.')
        if (!isNum(d.speed)) err(`${p}.speed`, 'speed must be radians/second.')
        break
      case 'oscillate':
        if (!['position', 'rotation', 'scale'].includes(d.prop as string)) err(`${p}.prop`, 'prop must be position | rotation | scale.')
        if (!['x', 'y', 'z'].includes(d.axis as string)) err(`${p}.axis`, 'axis must be x | y | z.')
        if (!isNum(d.amp)) err(`${p}.amp`, 'amp must be a number.')
        if (!isNum(d.freq)) err(`${p}.freq`, 'freq must be Hz.')
        if (d.phase !== undefined && !isNum(d.phase)) err(`${p}.phase`, 'phase must be radians.')
        break
      case 'orbit':
        if (!isVec3(d.center)) err(`${p}.center`, 'center must be [x, y, z].')
        if (!isNum(d.radius)) err(`${p}.radius`, 'radius must be a number.')
        if (!isNum(d.speed)) err(`${p}.speed`, 'speed must be radians/second.')
        if (d.axis !== undefined && !['y', 'z'].includes(d.axis as string)) err(`${p}.axis`, 'axis must be y | z.')
        if (d.phase !== undefined && !isNum(d.phase)) err(`${p}.phase`, 'phase must be radians.')
        break
      case 'bounce':
        if (!isNum(d.amp)) err(`${p}.amp`, 'amp must be a number.')
        if (!isNum(d.freq)) err(`${p}.freq`, 'freq must be Hz.')
        if (d.axis !== undefined && !['x', 'y', 'z'].includes(d.axis as string)) err(`${p}.axis`, 'axis must be x | y | z.')
        if (d.phase !== undefined && !isNum(d.phase)) err(`${p}.phase`, 'phase must be radians.')
        break
      case 'followPath':
        if (!Array.isArray(d.points) || d.points.length < 2 || !d.points.every(isVec3)) {
          err(`${p}.points`, 'points must be an array of >= 2 [x, y, z] positions.')
        }
        if (!isNum(d.duration) || d.duration <= 0) err(`${p}.duration`, 'duration must be > 0 (seconds).')
        if (d.loop !== undefined && typeof d.loop !== 'boolean') err(`${p}.loop`, 'loop must be a boolean.')
        if (d.orient !== undefined && typeof d.orient !== 'boolean') err(`${p}.orient`, 'orient must be a boolean.')
        break
      default:
        err(`${p}.type`, 'type must be spin | oscillate | orbit | bounce | followPath.')
    }
  })
}

function validateConstraints(constraints: unknown, path: string, err: (p: string, m: string) => void) {
  if (!Array.isArray(constraints)) return err(path, 'constraints must be an array.')
  constraints.forEach((c, i) => {
    const p = `${path}[${i}]`
    if (!isObj(c)) return err(p, 'constraint must be an object.')
    if (c.type === 'lookAt') {
      if (!isStr(c.targetId) || !c.targetId) err(`${p}.targetId`, 'targetId must be a non-empty string.')
    } else if (c.type === 'pivot') {
      if (!isVec3(c.offset)) err(`${p}.offset`, 'offset must be [x, y, z].')
    } else {
      err(`${p}.type`, 'type must be lookAt | pivot.')
    }
  })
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
