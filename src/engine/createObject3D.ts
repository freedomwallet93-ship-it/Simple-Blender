/**
 * createObject3D.ts — turns an ObjectConfig into a real three.js Object3D.
 *
 * Used by BOTH the interactive viewport (via <primitive>) and the headless
 * batch renderer, guaranteeing identical visuals in both paths.
 */

import * as THREE from 'three'
import { FontLoader, type Font, type FontData } from 'three/examples/jsm/loaders/FontLoader.js'
import { TextGeometry } from 'three/examples/jsm/geometries/TextGeometry.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'
import { clone as cloneSkeleton } from 'three/examples/jsm/utils/SkeletonUtils.js'
import helvetikerBold from 'three/examples/fonts/helvetiker_bold.typeface.json'
import type { GeometryConfig, MaterialConfig, ObjectConfig } from '../schema/sceneSchema'

/* ------------------------------------------------------------------ */
/* Material                                                            */
/* ------------------------------------------------------------------ */

export function createMaterial(cfg: MaterialConfig | undefined): THREE.MeshStandardMaterial {
  const opacity = cfg?.opacity ?? 1
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(cfg?.color ?? '#c9c9c9'),
    roughness: cfg?.roughness ?? 0.55,
    metalness: cfg?.metalness ?? 0,
    opacity,
    transparent: (cfg?.transparent ?? false) || opacity < 1,
    emissive: new THREE.Color(cfg?.emissive ?? '#000000'),
    emissiveIntensity: cfg?.emissiveIntensity ?? 1,
    wireframe: cfg?.wireframe ?? false,
    flatShading: cfg?.flatShading ?? false,
    side: cfg?.side === 'double' ? THREE.DoubleSide : cfg?.side === 'back' ? THREE.BackSide : THREE.FrontSide,
  })
  mat.userData.baseTransparent = mat.transparent
  return mat
}

/** Update an existing material in place from config (avoids rebuilding). */
export function applyMaterialConfig(mat: THREE.MeshStandardMaterial, cfg: MaterialConfig | undefined) {
  const opacity = cfg?.opacity ?? 1
  mat.color.set(cfg?.color ?? '#c9c9c9')
  mat.roughness = cfg?.roughness ?? 0.55
  mat.metalness = cfg?.metalness ?? 0
  mat.opacity = opacity
  mat.transparent = (cfg?.transparent ?? false) || opacity < 1
  mat.emissive.set(cfg?.emissive ?? '#000000')
  mat.emissiveIntensity = cfg?.emissiveIntensity ?? 1
  mat.wireframe = cfg?.wireframe ?? false
  mat.flatShading = cfg?.flatShading ?? false
  mat.side = cfg?.side === 'double' ? THREE.DoubleSide : cfg?.side === 'back' ? THREE.BackSide : THREE.FrontSide
  mat.userData.baseTransparent = mat.transparent
  mat.needsUpdate = true
}

/* ------------------------------------------------------------------ */
/* Geometry                                                            */
/* ------------------------------------------------------------------ */

let cachedFont: Font | null = null
function getFont(): Font {
  if (!cachedFont) cachedFont = new FontLoader().parse(helvetikerBold as unknown as FontData)
  return cachedFont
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
        const cx = (bb.max.x + bb.min.x) / 2
        const cy = (bb.max.y + bb.min.y) / 2
        const cz = (bb.max.z + bb.min.z) / 2
        geo.translate(-cx, -cy, -cz) // center the text on its origin
      }
      return geo
    }
    case 'gltf':
    default:
      // placeholder while the gltf loads (or when it fails)
      return new THREE.BoxGeometry(1, 1, 1)
  }
}

/* ------------------------------------------------------------------ */
/* GLTF loading                                                        */
/* ------------------------------------------------------------------ */

const gltfLoader = new GLTFLoader()
const gltfPromises = new Map<string, Promise<THREE.Group>>()

function loadGLTF(src: string): Promise<THREE.Group> {
  let p = gltfPromises.get(src)
  if (!p) {
    p = new Promise<THREE.Group>((resolve, reject) => {
      gltfLoader.load(src, (gltf) => resolve(gltf.scene), undefined, reject)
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
 * For `type: 'gltf'` a placeholder group is returned immediately and
 * populated once the model loads (call `onReady` to re-render helpers).
 */
export function createObject3D(config: ObjectConfig, options: CreateObjectOptions = {}): THREE.Object3D {
  const material = createMaterial(config.material)

  if (config.type === 'gltf') {
    const group = new THREE.Group()
    group.name = config.name ?? config.id
    group.userData.sceneObject = true
    group.userData.id = config.id
    group.userData.type = config.type

    // visible placeholder
    const ph = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), new THREE.MeshStandardMaterial({ color: '#3a3a44', wireframe: true }))
    ph.name = '__gltf_placeholder__'
    group.add(ph)

    const src = config.src
    if (src) {
      loadGLTF(src)
        .then((model) => {
          const instance = cloneSkeleton(model)
          instance.name = '__gltf_model__'
          // remove placeholder, add model
          const old = group.getObjectByName('__gltf_placeholder__')
          if (old) {
            old.traverse(disposeObject)
            group.remove(old)
          }
          instance.traverse((o) => {
            if ((o as THREE.Mesh).isMesh) {
              o.castShadow = config.castShadow ?? true
              o.receiveShadow = config.receiveShadow ?? true
            }
          })
          group.add(instance)
          options.onReady?.(group)
        })
        .catch((e) => {
          console.warn(`[studio] failed to load gltf "${src}"`, e)
          options.onError?.(group, e)
        })
    }
    applyBaseTransform(group, config)
    applyShadows(group, config)
    return group
  }

  const geometry = createGeometry(config.type, config.geometry)
  const mesh = new THREE.Mesh(geometry, meshMaterialArray(config.type, material))
  mesh.name = config.name ?? config.id
  mesh.castShadow = config.castShadow ?? (config.type !== 'plane')
  mesh.receiveShadow = config.receiveShadow ?? true
  // planes default to not casting shadows (ground planes)
  if (config.type === 'plane' && config.castShadow === undefined) mesh.castShadow = false

  const holder: THREE.Object3D = mesh
  holder.userData.sceneObject = true
  holder.userData.id = config.id
  holder.userData.type = config.type

  applyBaseTransform(holder, config)
  applyShadows(holder, config)
  return holder
}

/** Some types (text) work better with the shared material directly. */
function meshMaterialArray(_type: ObjectConfig['type'], material: THREE.Material): THREE.Material | THREE.Material[] {
  return material
}

function applyBaseTransform(obj: THREE.Object3D, config: ObjectConfig) {
  obj.position.fromArray(config.position ?? [0, 0, 0])
  obj.rotation.set(config.rotation?.[0] ?? 0, config.rotation?.[1] ?? 0, config.rotation?.[2] ?? 0)
  obj.scale.fromArray(config.scale ?? [1, 1, 1])
  obj.visible = config.visible !== false
}

function applyShadows(obj: THREE.Object3D, config: ObjectConfig) {
  obj.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) {
      o.castShadow = config.castShadow ?? (config.type === 'plane' ? false : true)
      o.receiveShadow = config.receiveShadow ?? true
    }
  })
}

/**
 * Apply non-geometry config (transform / visibility / material / shadows)
 * to an already-created object without rebuilding it.
 */
export function applyObjectConfig(obj: THREE.Object3D, config: ObjectConfig) {
  applyBaseTransform(obj, config)
  applyShadows(obj, config)
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) {
      const std = m as THREE.MeshStandardMaterial
      if (std.isMeshStandardMaterial) applyMaterialConfig(std, config.material)
    }
  })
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

/** Set object opacity across all materials (used by opacity keyframes). */
export function setObjectOpacity(obj: THREE.Object3D, opacity: number) {
  obj.traverse((o) => {
    const mesh = o as THREE.Mesh
    if (!mesh.isMesh) return
    const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
    for (const m of mats) {
      if (!m) continue
      m.opacity = opacity
      const base = m.userData.baseTransparent === true
      m.transparent = base || opacity < 1
      m.depthWrite = opacity >= 1
      m.needsUpdate = false
    }
  })
}
