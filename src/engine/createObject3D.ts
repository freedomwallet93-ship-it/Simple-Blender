/**
 * createObject3D.ts — turns an ObjectConfig into a real three.js Object3D.
 *
 * Used by BOTH the interactive viewport (via <primitive>) and the headless
 * batch renderer, guaranteeing identical visuals in both paths.
 *
 * New in the explainer upgrade:
 *  - primitives: arrow, dashedArc, extrude, emitter (instanced particles)
 *  - materials: toon shading + inverted-hull outline, ghost X-ray dissolve,
 *    clipping-plane cutaways
 *  - glTF: nodeName extraction, targetHeight / autoGround auto-fit,
 *    deterministic embedded clip playback (mixer.setTime)
 *  - constraints: pivot (hinge) wrapping
 */

import * as THREE from 'three'
import { FontLoader, type Font, type FontData } from 'three/examples/jsm/loaders/FontLoader.js'
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js'
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js'
import helvetikerBold from 'three/examples/fonts/helvetiker_bold.typeface.json'
import type { GeometryConfig, MaterialConfig, ObjectConfig, Vec3 } from '../schema/sceneSchema'
import { trackHasKeys } from './animation'
import { presetModelUrl, setupCharacterAnimation } from './characterEngine'

/* ------------------------------------------------------------------ */
/* Material                                                            */
/* ------------------------------------------------------------------ */

const GHOST_CYAN = new THREE.Color('#66faff')

let cachedGradientMap: THREE.DataTexture | null = null
/** 3-step ramp for MeshToonMaterial (offline, no texture fetch). */
function getGradientMap(): THREE.DataTexture {
  if (!cachedGradientMap) {
    const data = new Uint8Array([90, 180, 255])
    const tex = new THREE.DataTexture(data, data.length, 1, THREE.RedFormat)
    tex.minFilter = THREE.NearestFilter
    tex.magFilter = THREE.NearestFilter
    tex.generateMipmaps = false
    tex.needsUpdate = true
    cachedGradientMap = tex
  }
  return cachedGradientMap
}

export function createMaterial(cfg: MaterialConfig | undefined): THREE.MeshStandardMaterial | THREE.MeshToonMaterial {
  const opacity = cfg?.opacity ?? 1
  const toon = cfg?.shading === 'toon'
  const common = {
    color: new THREE.Color(cfg?.color ?? '#c9c9c9'),
    opacity,
    transparent: (cfg?.transparent ?? false) || opacity < 1,
    emissive: new THREE.Color(cfg?.emissive ?? '#000000'),
    emissiveIntensity: cfg?.emissiveIntensity ?? 1,
    wireframe: cfg?.wireframe ?? false,
    flatShading: cfg?.flatShading ?? false,
    side: cfg?.side === 'double' ? THREE.DoubleSide : cfg?.side === 'back' ? THREE.BackSide : THREE.FrontSide,
  }

  let mat: THREE.MeshStandardMaterial | THREE.MeshToonMaterial
  if (toon) {
    mat = new THREE.MeshToonMaterial({ ...common, gradientMap: getGradientMap() })
  } else {
    mat = new THREE.MeshStandardMaterial({
      ...common,
      roughness: cfg?.roughness ?? 0.55,
      metalness: cfg?.metalness ?? 0,
    })
  }
  mat.userData.baseTransparent = mat.transparent
  mat.userData.opacityBase = opacity
  mat.userData.baseColor = mat.color.clone()
  mat.userData.baseWireframe = mat.wireframe
  return mat
}

/** Update an existing material in place from config (avoids rebuilding). */
/**
 * Apply ONLY the fields explicitly present in cfg — used for gltf materials so
 * baked GLB textures/colors are never clobbered with defaults.
 */
export function applyMaterialConfigPartial(mat: THREE.Material, cfg: MaterialConfig | undefined) {
  if (!cfg) return
  const anyMat = mat as any
  if (cfg.color !== undefined && anyMat.color && !anyMat.userData?.lockColor) anyMat.color.set(cfg.color)
  if (cfg.roughness !== undefined && 'roughness' in anyMat) anyMat.roughness = cfg.roughness
  if (cfg.metalness !== undefined && 'metalness' in anyMat) anyMat.metalness = cfg.metalness
  if (cfg.emissive !== undefined && 'emissive' in anyMat) anyMat.emissive.set(cfg.emissive)
  if (cfg.emissiveIntensity !== undefined && 'emissive' in anyMat) anyMat.emissiveIntensity = cfg.emissiveIntensity
  if (cfg.wireframe !== undefined && 'wireframe' in anyMat) anyMat.wireframe = cfg.wireframe
  if (cfg.flatShading !== undefined && 'flatShading' in anyMat) anyMat.flatShading = cfg.flatShading
  if (cfg.side !== undefined) {
    anyMat.side = cfg.side === 'double' ? THREE.DoubleSide : cfg.side === 'back' ? THREE.BackSide : THREE.FrontSide
  }
  if (cfg.opacity !== undefined) {
    anyMat.opacity = cfg.opacity
    anyMat.transparent = (cfg.transparent ?? false) || cfg.opacity < 1
  }
  anyMat.needsUpdate = true
  applyClippingConfig(mat, cfg)
}

/** Clone-time bookkeeping for GLB materials: remember originals for ghost restore. */
function prepareGltfMaterial(mat: THREE.Material, cfg: MaterialConfig | undefined) {
  const anyMat = mat as any
  if (anyMat.color) anyMat.userData.baseColor = anyMat.color.clone()
  anyMat.userData.opacityBase = anyMat.opacity ?? 1
  anyMat.userData.baseTransparent = anyMat.transparent === true
  anyMat.userData.baseWireframe = anyMat.wireframe === true
  applyMaterialConfigPartial(mat, cfg)
}

export function applyMaterialConfig(mat: THREE.Material, cfg: MaterialConfig | undefined) {
  const m = mat as THREE.MeshStandardMaterial & Record<string, any>
  const opacity = cfg?.opacity ?? 1
  const anyMat = m as any

  if (anyMat.color && !anyMat.userData?.lockColor) anyMat.color.set(cfg?.color ?? '#c9c9c9')
  if ('roughness' in anyMat) anyMat.roughness = cfg?.roughness ?? 0.55
  if ('metalness' in anyMat) anyMat.metalness = cfg?.metalness ?? 0
  if ('emissive' in anyMat) {
    anyMat.emissive.set(cfg?.emissive ?? '#000000')
    anyMat.emissiveIntensity = cfg?.emissiveIntensity ?? 1
  }
  if ('wireframe' in anyMat) anyMat.wireframe = cfg?.wireframe ?? false
  if ('flatShading' in anyMat) anyMat.flatShading = cfg?.flatShading ?? false
  anyMat.side = cfg?.side === 'double' ? THREE.DoubleSide : cfg?.side === 'back' ? THREE.BackSide : THREE.FrontSide

  anyMat.opacity = opacity
  anyMat.transparent = (cfg?.transparent ?? false) || opacity < 1
  anyMat.userData.baseTransparent = anyMat.transparent
  anyMat.userData.opacityBase = opacity
  if (anyMat.color) anyMat.userData.baseColor = anyMat.color.clone()
  anyMat.userData.baseWireframe = anyMat.wireframe
  anyMat.needsUpdate = true

  applyClippingConfig(mat, cfg)
}

/** Configure (or clear) a material's clipping plane. */
function applyClippingConfig(mat: THREE.Material, cfg: MaterialConfig | undefined) {
  const anyMat = mat as any
  const cp = cfg?.clippingPlane
  if (!cp) {
    if (anyMat.clippingPlanes?.length) {
      anyMat.clippingPlanes = []
      anyMat.needsUpdate = true
    }
    delete anyMat.userData.clip
    return
  }
  if (!anyMat.clippingPlanes?.length) {
    anyMat.clippingPlanes = [new THREE.Plane(new THREE.Vector3(...cp.normal), cp.constant)]
    anyMat.clipShadows = true
    anyMat.needsUpdate = true
  } else {
    anyMat.clippingPlanes[0].set(new THREE.Vector3(...cp.normal), cp.constant)
  }
  anyMat.userData.clip = {
    normal: [...cp.normal] as Vec3,
    constant: cp.constant,
    space: cp.space ?? 'world',
    plane: anyMat.clippingPlanes[0],
    capColor: (cp as { capColor?: string }).capColor,
  }
}

/**
 * Ghost X-ray dissolve: `g` 0 → solid, 1 → invisible solid + translucent
 * cyan wireframe (opacity 0.2). Idempotent — recomputed from stored bases.
 */
function setGhost(mesh: THREE.Mesh, g: number) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  for (const mat of mats) {
    if (!mat) continue
    const anyMat = mat as any
    const baseOpacity = anyMat.userData?.opacityBase ?? 1
    const baseColor: THREE.Color = anyMat.userData?.baseColor ?? (anyMat.color as THREE.Color)
    anyMat.opacity = baseOpacity * (1 - g)
    anyMat.transparent = baseOpacity < 1 || g > 0 || anyMat.userData?.baseTransparent === true
    if (anyMat.color) {
      if (g > 0) anyMat.color.copy(baseColor).lerp(GHOST_CYAN, g)
      else anyMat.color.copy(baseColor)
    }
    anyMat.needsUpdate = true
  }

  // wireframe X-ray copy
  const wire = mesh.children.find((c) => c.userData.ghostWire) as THREE.Mesh | undefined
  if (wire) {
    wire.visible = g > 0.005
    const wm = wire.material as THREE.MeshBasicMaterial
    wm.opacity = 0.2 * g
  }
}

/** Lazily attach the cyan wireframe X-ray copy (only when ghost is used). */
function ensureGhostWire(mesh: THREE.Mesh) {
  if (mesh.userData.ghostWire || (mesh as THREE.InstancedMesh).isInstancedMesh) return
  if (mesh.children.some((c) => c.userData.ghostWire)) return
  const wire = new THREE.Mesh(mesh.geometry, new THREE.MeshBasicMaterial({
    color: GHOST_CYAN,
    wireframe: true,
    transparent: true,
    opacity: 0,
    depthWrite: false,
  }))
  wire.userData.ghostWire = true
  wire.visible = false
  wire.castShadow = false
  wire.receiveShadow = false
  wire.raycast = () => {}
  mesh.add(wire)
}

/** Lazily attach the inverted-hull cartoon outline. */
function ensureOutline(mesh: THREE.Mesh, outline: { color?: string; thickness?: number }) {
  let outlineMesh = mesh.children.find((c) => c.userData.outline) as THREE.Mesh | undefined
  if (!outlineMesh) {
    const mat = new THREE.MeshBasicMaterial({ color: outline.color ?? '#101014', side: THREE.BackSide })
    mat.userData.uThickness = { value: outline.thickness ?? 0.02 }
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uThickness = mat.userData.uThickness
      shader.vertexShader =
        'uniform float uThickness;\n' +
        shader.vertexShader.replace('#include <begin_vertex>', '#include <begin_vertex>\n\ttransformed += normal * uThickness;')
    }
    outlineMesh = new THREE.Mesh(mesh.geometry, mat)
    outlineMesh.userData.outline = true
    outlineMesh.castShadow = false
    outlineMesh.receiveShadow = false
    outlineMesh.raycast = () => {}
    mesh.add(outlineMesh)
  } else {
    const om = outlineMesh.material as THREE.MeshBasicMaterial & { userData: any }
    om.color.set(outline.color ?? '#101014')
    if (om.userData.uThickness) om.userData.uThickness.value = outline.thickness ?? 0.02
  }
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

let cachedFont: Font | null = null
function getFont(): Font {
  if (!cachedFont) cachedFont = new FontLoader().parse(helvetikerBold as unknown as FontData)
  return cachedFont
}

/** Sub-range of a curve (used to build individual dashes). */
class SubCurve extends THREE.Curve<THREE.Vector3> {
  constructor(private base: THREE.Curve<THREE.Vector3>, private u0: number, private u1: number) {
    super()
  }
  override getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    return this.base.getPoint(this.u0 + (this.u1 - this.u0) * t, target)
  }
}

export function createGeometry(type: ObjectConfig['type'], cfg: GeometryConfig | undefined): THREE.BufferGeometry {
  const g = cfg ?? {}
  switch (type) {
    case 'box':
      return new THREE.BoxGeometry(g.width ?? 1, g.height ?? 1, g.depth ?? 1)
    case 'sphere':
      return new THREE.SphereGeometry(g.radius ?? 0.5, g.widthSegments ?? 32, g.heightSegments ?? 16)
    case 'cylinder':
      return new THREE.CylinderGeometry(g.radiusTop ?? 0.5, g.radiusBottom ?? 0.5, g.height ?? 1, g.radialSegments ?? 32)
    case 'cone':
      return new THREE.ConeGeometry(g.radius ?? 0.5, g.height ?? 1, g.radialSegments ?? 32)
    case 'plane':
      return new THREE.PlaneGeometry(g.width ?? 1, g.height ?? 1)
    case 'torus':
      return new THREE.TorusGeometry(g.radius ?? 0.5, g.tube ?? 0.2, g.tubularSegments ?? 16, g.radialSegments ?? 48)
    case 'text': {
      const text = g.text ?? 'Text'
      const geo = new TextGeometry(text, {
        font: getFont(),
        size: g.size ?? 1,
        depth: g.depth ?? 0.2,
        curveSegments: 6,
        bevelEnabled: g.bevel ?? false,
        bevelThickness: 0.03,
        bevelSize: 0.02,
        bevelSegments: 2,
      })
      geo.computeBoundingBox()
      const bb = geo.boundingBox
      if (bb) {
        geo.translate(-(bb.max.x + bb.min.x) / 2, -(bb.max.y + bb.min.y) / 2, -(bb.max.z + bb.min.z) / 2)
      }
      return geo
    }
    case 'arrow':
      return createArrowGeometry(g)
    case 'extrude':
      return createExtrudeGeometry(g)
    case 'dashedArc':
      // built by buildDashedArc (needs materials too)
      return new THREE.BufferGeometry()
    case 'gltf':
    case 'emitter':
    default:
      return new THREE.BoxGeometry(1, 1, 1)
  }
}

/** Arrow pointing along +Z (so `lookAt` constraints aim it naturally). */
function createArrowGeometry(g: GeometryConfig): THREE.BufferGeometry {
  const length = Math.max(0.05, g.length ?? 1)
  const shaftR = g.shaftRadius ?? 0.05
  const headL = Math.min(length * 0.6, g.headLength ?? 0.3)
  const headR = g.headRadius ?? 0.12
  const shaftLen = Math.max(0.01, length - headL)

  const shaft = new THREE.CylinderGeometry(shaftR, shaftR, shaftLen, 12, 1, false)
  shaft.rotateX(Math.PI / 2) // +Y → +Z
  shaft.translate(0, 0, shaftLen / 2)

  const head = new THREE.ConeGeometry(headR, headL, 16)
  head.rotateX(Math.PI / 2) // tip → +Z
  head.translate(0, 0, shaftLen + headL / 2)

  const merged = mergeGeometries([shaft, head], false)
  shaft.dispose()
  head.dispose()
  return merged ?? new THREE.BoxGeometry(0.1, 0.1, length)
}

/** 2D polygon extruded along Z, centered on its origin. */
function createExtrudeGeometry(g: GeometryConfig): THREE.BufferGeometry {
  const pts = (g.points ?? [[-0.5, -0.5], [0.5, -0.5], [0.5, 0.5], [-0.5, 0.5]]).map(([x, y]) => new THREE.Vector2(x, y))
  const shape = new THREE.Shape(pts)
  const geo = new THREE.ExtrudeGeometry(shape, { depth: g.depth ?? 0.2, bevelEnabled: false })
  geo.center()
  return geo
}

export interface DashedArcBuild {
  geometry: THREE.BufferGeometry
  totalIndices: number
}

/** Curved dashed bezier arc built as merged dash tubes with alternating groups. */
export function buildDashedArc(g: GeometryConfig): DashedArcBuild {
  const from = new THREE.Vector3().fromArray(g.from ?? [-2, 0, 0])
  const to = new THREE.Vector3().fromArray(g.to ?? [2, 0, 0])
  const mid = from.clone().lerp(to, 0.5)
  mid.y += g.arcHeight ?? 1.5
  const curve = new THREE.QuadraticBezierCurve3(from, mid, to)

  const dashCount = Math.max(2, Math.round(g.dashes ?? 16))
  const drawn = 0.55 // fraction of each segment that is solid
  const tube = g.tube ?? 0.045

  const parts: THREE.BufferGeometry[] = []
  for (let i = 0; i < dashCount; i++) {
    const u0 = i / dashCount
    const u1 = u0 + drawn / dashCount
    parts.push(new THREE.TubeGeometry(new SubCurve(curve, u0, u1), 4, tube, 6, false))
  }
  const merged = mergeGeometries(parts, true)
  parts.forEach((p) => p.dispose())
  if (!merged) return { geometry: new THREE.BoxGeometry(0.1, 0.1, 0.1), totalIndices: 0 }
  merged.groups.forEach((gr, i) => {
    gr.materialIndex = i % 2
  })
  return { geometry: merged, totalIndices: merged.index?.count ?? 0 }
}

/* ------------------------------------------------------------------ */
/* Deterministic particle hashing                                      */
/* ------------------------------------------------------------------ */

function hash(seed: number, i: number, salt: number): number {
  const x = Math.sin(seed * 127.1 + i * 311.7 + salt * 74.7) * 43758.5453
  return x - Math.floor(x)
}

const scratchObj = new THREE.Object3D()
const scratchColor = new THREE.Color()
const tmpColorB = new THREE.Color()

/**
 * Deterministically place every particle of an emitter at time t.
 * Closed-form (birth staggered by hash) — no simulation state, renders
 * identically on every machine and at every scrub position.
 */
export function updateEmitter(mesh: THREE.InstancedMesh, cfg: GeometryConfig | undefined, t: number) {
  const g = cfg ?? {}
  const count = mesh.count
  const lifetime = Math.max(0.05, g.lifetime ?? 1.2)
  const seed = g.seed ?? 1
  const shape = g.shape ?? 'point'
  const shapeSize = g.size ?? 0.2
  const particleSize = g.particleSize ?? 0.08
  const spread = g.spread ?? 0.4
  const gravity = g.gravity ?? -4.9
  const velocity = g.velocity ?? ([0, 2, 0] as Vec3)
  const speed = Math.hypot(velocity[0], velocity[1], velocity[2]) || 0.0001
  const baseDir = [velocity[0] / speed, velocity[1] / speed, velocity[2] / speed]
  scratchColor.set(g.colorStart ?? '#ffd54a')
  tmpColorB.set(g.colorEnd ?? '#ff4a2d')

  for (let i = 0; i < count; i++) {
    const birth = hash(seed, i, 1) * lifetime
    let age = (t - birth) % lifetime
    if (age < 0) age += lifetime
    const u = age / lifetime

    // spawn offset
    let sx = 0
    let sy = 0
    let sz = 0
    if (shape === 'sphere') {
      const rx = hash(seed, i, 2) * 2 - 1
      const ry = hash(seed, i, 3) * 2 - 1
      const rz = hash(seed, i, 4) * 2 - 1
      const len = Math.hypot(rx, ry, rz) || 1
      const r = shapeSize * (0.4 + 0.6 * hash(seed, i, 5))
      sx = (rx / len) * r
      sy = (ry / len) * r
      sz = (rz / len) * r
    } else if (shape === 'box') {
      sx = (hash(seed, i, 2) * 2 - 1) * shapeSize
      sy = (hash(seed, i, 3) * 2 - 1) * shapeSize
      sz = (hash(seed, i, 4) * 2 - 1) * shapeSize
    }

    // direction: base velocity cone jittered by spread
    const jx = (hash(seed, i, 6) * 2 - 1) * spread
    const jy = (hash(seed, i, 7) * 2 - 1) * spread
    const jz = (hash(seed, i, 8) * 2 - 1) * spread
    let dx = baseDir[0] + jx
    let dy = baseDir[1] + jy
    let dz = baseDir[2] + jz
    const dlen = Math.hypot(dx, dy, dz) || 1
    dx /= dlen
    dy /= dlen
    dz /= dlen

    const x = sx + dx * speed * age
    const y = sy + dy * speed * age + 0.5 * gravity * age * age
    const z = sz + dz * speed * age

    const fadeIn = Math.min(1, u / 0.08)
    const fadeOut = 1 - u
    const s = particleSize * fadeIn * fadeOut

    scratchObj.position.set(x, y, z)
    scratchObj.scale.setScalar(Math.max(0.0001, s))
    scratchObj.rotation.set(hash(seed, i, 9) * 6.283, hash(seed, i, 10) * 6.283, 0)
    scratchObj.updateMatrix()
    mesh.setMatrixAt(i, scratchObj.matrix)

    scratchColor.set(g.colorStart ?? '#ffd54a').lerp(tmpColorB.set(g.colorEnd ?? '#ff4a2d'), u)
    mesh.setColorAt(i, scratchColor)
  }
  mesh.instanceMatrix.needsUpdate = true
  if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true
}

/* ------------------------------------------------------------------ */
/* GLTF loading                                                        */
/* ------------------------------------------------------------------ */

/* Draco decoder wasm/js shipped in public/draco/ (works offline). */
const dracoLoader = new DRACOLoader()
dracoLoader.setDecoderPath(`${import.meta.env.BASE_URL}draco/`)

const gltfLoader = new GLTFLoader()
gltfLoader.setDRACOLoader(dracoLoader)
gltfLoader.setMeshoptDecoder(MeshoptDecoder)

/**
 * KHR_materials_pbrSpecularGlossiness (Sketchfab/Fab legacy) -> core
 * pbrMetallicRoughness. Converts diffuse color/texture (preserved exactly) and
 * glossiness -> roughness so models like kukirin_g4.glb stop rendering flat grey
 * in three r169+ (which dropped native specGloss support).
 *
 * Registered as a parser plugin named exactly like the extension so three
 * treats it as known, and runs in beforeRoot() -- before any material loads.
 */
function KHR_materials_pbrSpecularGlossiness(parser: { json: any }) {
  return {
    name: 'KHR_materials_pbrSpecularGlossiness',
    beforeRoot() {
      try {
        convertSpecGlossMaterials(parser.json)
      } catch (e) {
        console.warn('[studio] specGloss conversion failed', e)
      }
      return null
    },
  }
}
gltfLoader.register(KHR_materials_pbrSpecularGlossiness as any)

/** Rewrite specGloss material defs in-place -> metallic-roughness. Returns count. */
function convertSpecGlossMaterials(json: any): number {
  if (!json || !Array.isArray(json.materials)) return 0
  let n = 0
  for (const m of json.materials) {
    const ext = m?.extensions?.['KHR_materials_pbrSpecularGlossiness']
    if (!ext) continue
    const mr: any = {}
    if (Array.isArray(ext.diffuseFactor)) mr.baseColorFactor = ext.diffuseFactor
    if (ext.diffuseTexture) mr.baseColorTexture = ext.diffuseTexture
    const gloss = typeof ext.glossinessFactor === 'number' ? ext.glossinessFactor : 1
    mr.roughnessFactor = Math.min(1, Math.max(0, 1 - gloss))
    mr.metallicFactor = 0 // dielectric approximation (specular ignored)
    m.pbrMetallicRoughness = mr
    delete m.extensions['KHR_materials_pbrSpecularGlossiness']
    if (m.extensions && Object.keys(m.extensions).length === 0) delete m.extensions
    n++
  }
  if (n > 0) console.log(`[studio] converted ${n} specGloss material(s) to metallic-roughness`)
  return n
}

const gltfPromises = new Map<string, Promise<any>>()

function loadGLTF(src: string): Promise<any> {
  let p = gltfPromises.get(src)
  if (!p) {
    p = new Promise((resolve, reject) => {
      gltfLoader.load(src, (gltf) => resolve(gltf), undefined, reject)
    })
    gltfPromises.set(src, p)
    p.catch(() => gltfPromises.delete(src)) // allow retry after failure
  }
  return p
}

/* ------------------------------------------------------------------ */
/* Object creation                                                     */
/* ------------------------------------------------------------------ */

export interface CreateObjectOptions {
  /** Called once a gltf model finishes loading (async populate). */
  onReady?: (obj: THREE.Object3D) => void
  /** Called when async loading fails (placeholder remains). */
  onError?: (obj: THREE.Object3D, error: unknown) => void
}

/**
 * Create the three.js object for an ObjectConfig.
 * Returns a holder whose `userData` carries `{ sceneObject, id, type }` and,
 * for pivot-constrained objects, `userData.hinge` (the rotation target).
 */
export function createObject3D(config: ObjectConfig, options: CreateObjectOptions = {}): THREE.Object3D {
  let content: THREE.Object3D
  let isMeshContent = false

  if (config.type === 'gltf') {
    content = createGltfGroup(config, options)
  } else if (config.type === 'emitter') {
    const g = config.geometry ?? {}
    const count = Math.min(5000, Math.max(1, Math.round(g.count ?? 120)))
    const geo = new THREE.IcosahedronGeometry(1, 0)
    const mat = new THREE.MeshBasicMaterial({
      color: '#ffffff',
      transparent: true,
      depthWrite: false,
      opacity: config.material?.opacity ?? 1,
    })
    mat.userData.baseTransparent = true
    mat.userData.opacityBase = config.material?.opacity ?? 1
    mat.userData.baseColor = mat.color.clone()
    const mesh = new THREE.InstancedMesh(geo, mat, count)
    mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage)
    mesh.frustumCulled = false
    mesh.castShadow = false
    mesh.receiveShadow = false
    content = mesh
    isMeshContent = true
  } else if (config.type === 'dashedArc') {
    const g = config.geometry ?? {}
    const { geometry, totalIndices } = buildDashedArc(g)
    const matA = new THREE.MeshBasicMaterial({ color: g.colorA ?? '#ffffff' })
    const matB = new THREE.MeshBasicMaterial({ color: g.colorB ?? '#ff7a1a' })
    for (const m of [matA, matB]) {
      m.userData.lockColor = true
      m.userData.baseTransparent = false
      m.userData.opacityBase = 1
      m.userData.baseColor = m.color.clone()
    }
    const mesh = new THREE.Mesh(geometry, [matA, matB])
    mesh.userData.arcTotalIndices = totalIndices
    applyArcProgress(mesh, g.progress ?? 1)
    content = mesh
    isMeshContent = true
  } else {
    const geometry = createGeometry(config.type, config.geometry)
    const material = createMaterial(config.material)
    const mesh = new THREE.Mesh(geometry, material)
    content = mesh
    isMeshContent = true
  }

  content.name = config.name ?? config.id
  if (isMeshContent) {
    const mesh = content as THREE.Mesh
    mesh.castShadow = config.castShadow ?? config.type !== 'plane'
    mesh.receiveShadow = config.receiveShadow ?? true
    if (config.type === 'plane' && config.castShadow === undefined) mesh.castShadow = false
    if (config.type === 'emitter') {
      mesh.castShadow = false
      mesh.receiveShadow = false
    }
  }

  /* pivot (hinge) wrapping — rotation moves to the hinge group */
  let holder: THREE.Object3D = content
  const pivot = config.constraints?.find((c) => c.type === 'pivot')
  if (pivot && pivot.type === 'pivot') {
    const node = new THREE.Group()
    const hinge = new THREE.Group()
    hinge.position.fromArray(pivot.offset)
    content.position.set(-pivot.offset[0], -pivot.offset[1], -pivot.offset[2])
    hinge.add(content)
    node.add(hinge)
    node.userData.hinge = hinge
    holder = node
  }

  holder.userData.sceneObject = true
  holder.userData.id = config.id
  holder.userData.type = config.type

  applyObjectTransform(holder, config)
  applyObjectConfig(holder, config)
  return holder
}

function applyObjectTransform(holder: THREE.Object3D, config: ObjectConfig) {
  const hinge = holder.userData.hinge as THREE.Object3D | undefined
  const rotTarget = hinge ?? holder
  holder.position.fromArray(config.position ?? [0, 0, 0])
  if (hinge) holder.rotation.set(0, 0, 0)
  rotTarget.rotation.set(config.rotation?.[0] ?? 0, config.rotation?.[1] ?? 0, config.rotation?.[2] ?? 0)
  holder.scale.fromArray(config.scale ?? [1, 1, 1])
  holder.visible = config.visible !== false
}

/** Apply dashedArc reveal via index drawRange (cheap, no geometry rebuild). */
export function applyArcProgress(mesh: THREE.Mesh, progress: number) {
  const total = (mesh.userData.arcTotalIndices as number) ?? 0
  if (!total) return
  const p = Math.min(1, Math.max(0, progress))
  mesh.geometry.setDrawRange(0, Math.max(0, Math.floor(total * p)))
}

function createGltfGroup(config: ObjectConfig, options: CreateObjectOptions): THREE.Group {
  const group = new THREE.Group()
  group.name = config.name ?? config.id

  // visible placeholder while loading
  const ph = new THREE.Mesh(
    new THREE.BoxGeometry(1, 1, 1),
    new THREE.MeshStandardMaterial({ color: '#3a3a44', wireframe: true }),
  )
  ph.name = '__gltf_placeholder__'
  group.add(ph)

  const src = config.src ?? (config.preset ? presetModelUrl(config.preset) : undefined)
  if (src) {
    // Readers (batch renderer) await this before stepping frames so .glb models
    // are fully loaded instead of rendering the 1×1×1 placeholder box.
    const ready = loadGLTF(src)
      .then((gltf) => {
        // per-instance clone: gltf.scene is CACHED — extraction/fit must never mutate it
        let content: THREE.Object3D = cloneSkeleton(gltf.scene)

        // extract a named sub-object from a multi-model pack
        if (config.nodeName) {
          const found = content.getObjectByName(config.nodeName)
          if (found) {
            content.updateMatrixWorld(true)
            const world = found.matrixWorld.clone()
            found.removeFromParent()
            // decompose bakes the pack transform WITHOUT double-applying the
            // node's own local transform (applyMatrix4 would rotate twice)
            world.decompose(found.position, found.quaternion, found.scale)
            content = found
          } else {
            console.warn(`[studio] nodeName "${config.nodeName}" not found in ${src}`)
          }
        }

        // fit container: autoGround / targetHeight
        const fit = new THREE.Group()
        fit.name = '__gltf_fit__'
        fit.add(content)
        group.add(fit)

        // optional pre-rotation for Z-up packs (applied before fit measurement)
        if (config.preRotation) {
          fit.rotation.set(config.preRotation[0] ?? 0, config.preRotation[1] ?? 0, config.preRotation[2] ?? 0)
        }

        const applyFit = () => {
          fit.updateMatrixWorld(true)
          const box = new THREE.Box3().setFromObject(fit)
          const size = box.getSize(new THREE.Vector3())
          if (config.targetHeight && size.y > 1e-6) {
            const s = config.targetHeight / size.y
            fit.scale.setScalar(s)
            fit.updateMatrixWorld(true)
          }
          if (config.autoGround) {
            // ground Y to 0 AND center X/Z — Sketchfab/grid-packed models are
            // often off-origin; without this they render off-screen.
            fit.updateMatrixWorld(true)
            const box2 = new THREE.Box3().setFromObject(fit)
            const center = box2.getCenter(new THREE.Vector3())
            fit.position.x -= center.x
            fit.position.z -= center.z
            fit.position.y -= box2.min.y
          }
        }
        applyFit()

        // remove placeholder
        const old = group.getObjectByName('__gltf_placeholder__')
        if (old) {
          old.traverse(disposeObject)
          group.remove(old)
        }

        // shadows
        fit.traverse((o) => {
          if ((o as THREE.Mesh).isMesh) {
            o.castShadow = config.castShadow ?? true
            o.receiveShadow = config.receiveShadow ?? true
          }
        })

        // Materials: GLB materials are SHARED with the cached gltf.scene — clone
        // them per instance, record original color/opacity (so ghost/dissolve can
        // restore), then apply ONLY the fields the user explicitly set (never the
        // #c9c9c9 default that would destroy baked textures), and attach
        // clipping / outline / ghost layers now that real meshes exist.
        fit.traverse((o) => {
          const mesh = o as THREE.Mesh
          if (!mesh.isMesh) return
          const list = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
          const cloned = list.map((m) => {
            if (!m) return m
            const c = m.clone()
            prepareGltfMaterial(c, config.material)
            return c
          })
          mesh.material = Array.isArray(mesh.material) ? cloned : cloned[0]

          if (config.material?.outline) ensureOutline(mesh, config.material.outline)
          const ghost = config.material?.ghost ?? 0
          const wantsGhost = ghost > 0 || trackHasKeys(config.animation?.ghost as any)
          if (wantsGhost && !(mesh as THREE.InstancedMesh).isInstancedMesh) ensureGhostWire(mesh)
          if (wantsGhost || ghost > 0) setGhost(mesh, ghost)
          updateLocalClipping(group, mesh, config, undefined)
        })

        // character path (preset / retarget / sequence / compose): the character
        // engine owns playback — it may load preset clip files before building
        // the mixer or sequence player
        const isCharacter = !!(
          config.preset ||
          config.animationSequence ||
          config.composeClip ||
          config.retargetFrom
        )

        // deterministic embedded animation playback: mixer.setTime(t * clipSpeed)
        const clips = gltf.animations ?? []
        if (!isCharacter && clips.length > 0) {
          let clipIndex = 0
          if (typeof config.clip === 'number') clipIndex = Math.max(0, Math.min(clips.length - 1, Math.round(config.clip)))
          else if (typeof config.clip === 'string') {
            const idx = clips.findIndex((c: THREE.AnimationClip) => c.name === config.clip)
            if (idx >= 0) clipIndex = idx
            else console.warn(`[studio] clip "${config.clip}" not found; available: ${clips.map((c: THREE.AnimationClip) => c.name).join(', ')}`)
          }
          const mixer = new THREE.AnimationMixer(content)
          const action = mixer.clipAction(clips[clipIndex])
          action.play()
          group.userData.mixer = mixer
          group.userData.clipSpeed = config.clipSpeed ?? 1
        }

        // per-node keyframe animation targets (nodeAnimations) — resolved once,
        // sampled per frame by buildSceneGraph.applyTimeToRoot
        if (config.nodeAnimations) {
          const entries: { node: THREE.Object3D; tracks: any }[] = []
          for (const [nodeName, tracks] of Object.entries(config.nodeAnimations)) {
            const target = content.getObjectByName(nodeName)
            if (!target) {
              console.warn(`[studio] nodeAnimations node "${nodeName}" not found in ${src}`)
              continue
            }
            entries.push({ node: target, tracks })
          }
          if (entries.length) group.userData.nodeAnims = entries
        }

        // character animation layer (async: may load preset clip files)
        if (isCharacter) {
          return setupCharacterAnimation(
            group,
            content,
            { animations: clips, scenes: [content] },
            config,
            { loadGLTF, onError: (e) => options.onError?.(content, e) },
          )
        }

        options.onReady?.(group)
      })
      .catch((e) => {
        console.warn(`[studio] failed to load gltf "${src}"`, e)
        options.onError?.(group, e)
      })
    // Readers (batch renderer) await this before stepping frames. Resolved — not
    // rejected — on failure too, so a 404 model can never deadlock a render.
    group.userData.readyPromise = ready
  }
  return group
}

/* ------------------------------------------------------------------ */
/* In-place config application                                         */
/* ------------------------------------------------------------------ */

/**
 * Apply non-geometry config (transform / visibility / material / shadows /
 * ghost / outline / clipping / arc progress) to an already-created object
 * without rebuilding it.
 */
export function applyObjectConfig(obj: THREE.Object3D, config: ObjectConfig) {
  applyObjectTransform(obj, config)

  const ghostTrack = config.animation?.ghost
  const wantsGhost = (config.material?.ghost !== undefined && config.material.ghost > 0) || trackHasKeys(ghostTrack as any)
  const baseGhost = config.material?.ghost ?? 0

  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    if (mesh.userData.ghostWire || mesh.userData.outline) return // auxiliary layers keep their own look

    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) {
      if (!m) continue
      // gltf: explicit fields only — never overwrite baked GLB textures with defaults
      if (config.type === 'gltf') applyMaterialConfigPartial(m, config.material)
      else applyMaterialConfig(m, config.material)
    }

    if (config.type === 'dashedArc') {
      applyArcProgress(mesh, config.geometry?.progress ?? 1)
      const arr = Array.isArray(mesh.material) ? mesh.material : []
      if (arr[0]) (arr[0] as THREE.MeshBasicMaterial).color.set(config.geometry?.colorA ?? '#ffffff')
      if (arr[1]) (arr[1] as THREE.MeshBasicMaterial).color.set(config.geometry?.colorB ?? '#ff7a1a')
    }

    if (config.material?.outline) ensureOutline(mesh, config.material.outline)
    if (wantsGhost && !(mesh as THREE.InstancedMesh).isInstancedMesh) ensureGhostWire(mesh)
    if (wantsGhost || baseGhost > 0) setGhost(mesh, baseGhost)

    updateLocalClipping(obj, mesh, config, undefined)
  })

  // shadows
  obj.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && !o.userData.ghostWire && !o.userData.outline) {
      o.castShadow = config.castShadow ?? (config.type === 'plane' || config.type === 'emitter' ? false : true)
      o.receiveShadow = config.receiveShadow ?? true
      if (config.type === 'emitter') {
        o.castShadow = false
        o.receiveShadow = false
      }
    }
  })
}

/** Re-derive a clipping plane (world or local space) with an optional animated constant. */
/* --- solid cross-section caps (clippingPlane.capColor, stencil technique) --- */

let clipCapOrder = 1000 // renderOrder base so each stencil/cap pair runs after normal meshes

/**
 * Stencil cap per three.js webgl_clipping_stencil:
 *  - invisible back/front shells mark "inside the solid" (increment/decrement)
 *  - a cap plane draws where stencil != 0, then clears the stencil buffer.
 * Children of the mesh share its world transform automatically.
 */
function ensureClipCap(mesh: THREE.Mesh, clip: { plane: THREE.Plane; capColor?: string }) {
  const existing = mesh.userData.clipCap as { stencil: THREE.Mesh[]; cap: THREE.Mesh } | undefined
  if (existing) {
    const cm = existing.cap.material as THREE.MeshBasicMaterial
    if (clip.capColor && cm.color.getStyle() !== new THREE.Color(clip.capColor).getStyle()) cm.color.set(clip.capColor)
    for (const s of existing.stencil) (s.material as THREE.MeshBasicMaterial).clippingPlanes = [clip.plane]
    existing.cap.visible = true
    existing.stencil.forEach((s) => (s.visible = true))
    return existing
  }
  if (!clip.capColor) return null

  const geom = mesh.geometry
  const mkShell = (side: THREE.Side, op: THREE.StencilOp) => {
    const m = new THREE.MeshBasicMaterial({
      depthWrite: false,
      depthTest: false,
      colorWrite: false,
      stencilWrite: true,
      stencilFunc: THREE.AlwaysStencilFunc,
      side,
      clippingPlanes: [clip.plane],
    })
    m.stencilFail = op
    m.stencilZFail = op
    m.stencilZPass = op
    const sh = new THREE.Mesh(geom, m)
    sh.raycast = () => {}
    sh.userData.clipCapShell = true
    return sh
  }
  const back = mkShell(THREE.BackSide, THREE.IncrementWrapStencilOp)
  const front = mkShell(THREE.FrontSide, THREE.DecrementWrapStencilOp)

  const capMat = new THREE.MeshBasicMaterial({
    color: clip.capColor,
    side: THREE.DoubleSide,
    stencilWrite: true,
    stencilRef: 0,
    stencilFunc: THREE.NotEqualStencilFunc,
  })
  capMat.stencilFail = THREE.ReplaceStencilOp
  capMat.stencilZFail = THREE.ReplaceStencilOp
  capMat.stencilZPass = THREE.ReplaceStencilOp
  const cap = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), capMat)
  cap.raycast = () => {}
  cap.userData.clipCapFace = true
  cap.onAfterRender = (r) => r.clearStencil()

  const order = clipCapOrder
  clipCapOrder += 2
  back.renderOrder = order
  front.renderOrder = order
  cap.renderOrder = order + 1

  mesh.add(back)
  mesh.add(front)
  mesh.add(cap)

  // size once from geometry bounds (generous: covers any cross-section)
  geom.computeBoundingBox()
  const bb = geom.boundingBox
  const diag = bb ? bb.getSize(new THREE.Vector3()).length() : 2
  cap.scale.setScalar(Math.max(4, diag * 4))

  const pack = { stencil: [back, front], cap }
  mesh.userData.clipCap = pack
  return pack
}

/** Position/orient the cap plane (world-space plane → mesh-local) and keep it visible. */
function updateClipCap(mesh: THREE.Mesh, plane: THREE.Plane) {
  const pack = mesh.userData.clipCap as { stencil: THREE.Mesh[]; cap: THREE.Mesh } | undefined
  if (!pack) return
  mesh.updateWorldMatrix(true, false)
  const inv = new THREE.Matrix4().copy(mesh.matrixWorld).invert()
  const point = plane.normal.clone().multiplyScalar(-plane.constant)
  pack.cap.position.copy(point).applyMatrix4(inv)
  const qWorld = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), plane.normal)
  const qMesh = new THREE.Quaternion()
  mesh.getWorldQuaternion(qMesh).invert()
  pack.cap.quaternion.copy(qMesh).multiply(qWorld)
}

function setClipCapVisible(mesh: THREE.Mesh, visible: boolean) {
  const pack = mesh.userData.clipCap as { stencil: THREE.Mesh[]; cap: THREE.Mesh } | undefined
  if (!pack) return
  pack.cap.visible = visible
  for (const s of pack.stencil) s.visible = visible
}

function updateLocalClipping(holder: THREE.Object3D, mesh: THREE.Mesh, config: ObjectConfig, clipValue: number | undefined) {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  for (const m of mats) {
    const anyMat = m as any
    const clip = anyMat?.userData?.clip
    if (!clip) continue
    const constant = clipValue ?? clip.constant
    const plane: THREE.Plane = clip.plane
    plane.set(new THREE.Vector3(...clip.normal), constant)
    if (clip.space === 'local') {
      holder.updateWorldMatrix(true, false)
      plane.applyMatrix4(holder.matrixWorld)
    }
    // solid cross-section cap (stencil) — skipped for aux layers (ghost/outline)
    if (mesh.userData.ghostWire || mesh.userData.outline || mesh.userData.clipCapShell || mesh.userData.clipCapFace) continue
    if (clip.capColor) {
      ensureClipCap(mesh, clip as { plane: THREE.Plane; capColor?: string })
      updateClipCap(mesh, plane)
    } else {
      setClipCapVisible(mesh, false)
    }
  }
}

/** Recursively dispose geometry + materials of an object subtree. */
export function disposeObject(obj: THREE.Object3D) {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (mesh.isMesh) {
      mesh.geometry?.dispose()
      const mats = Array.isArray(mesh.material) ? mesh.material : mesh.material ? [mesh.material] : []
      for (const m of mats) m?.dispose()
    }
  })
}

/**
 * Set object opacity across all materials (used by opacity keyframes).
 * Records the base so ghost can multiply on top without compounding.
 */
export function setObjectOpacity(obj: THREE.Object3D, opacity: number) {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.ghostWire) return
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) {
      if (!m) continue
      const anyMat = m as any
      anyMat.opacity = opacity
      anyMat.userData.opacityBase = opacity
      const base = anyMat.userData.baseTransparent === true
      anyMat.transparent = base || opacity < 1
      anyMat.depthWrite = opacity >= 1
    }
  })
}

/** Apply the ghost X-ray dissolve across a subtree (per-frame, idempotent). */
export function applyGhost(obj: THREE.Object3D, ghost: number) {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.ghostWire || mesh.userData.outline) return
    setGhost(mesh, Math.min(1, Math.max(0, ghost)))
    // outline fades with the solid
    const outline = mesh.children.find((c) => c.userData.outline) as THREE.Mesh | undefined
    if (outline) {
      const om = outline.material as THREE.MeshBasicMaterial
      om.transparent = true
      om.opacity = 1 - ghost
      om.visible = ghost < 0.999
    }
  })
}

/** Per-frame clipping-plane update with an optional animated constant. */
export function applyClipping(obj: THREE.Object3D, config: ObjectConfig, clipValue: number | undefined) {
  if (!config.material?.clippingPlane && clipValue === undefined) return
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh || mesh.userData.ghostWire) return
    updateLocalClipping(obj, mesh, config, clipValue)
  })
}
