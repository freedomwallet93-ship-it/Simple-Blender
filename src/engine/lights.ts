/**
 * lights.ts — lighting presets and light-rig construction.
 *
 * Presets are exported both as data (`LIGHTING_PRESETS`) so they can be
 * baked straight into scene.json (self-contained, headless-safe), and as a
 * three.js light group builder for the viewport / renderer.
 */

import * as THREE from 'three'
import type { LightConfig, LightingPreset } from '../schema/sceneSchema'

export const LIGHTING_PRESETS: Record<LightingPreset, { label: string; lights: LightConfig[] }> = {
  studio: {
    label: 'Studio',
    lights: [
      { id: 'ambient', type: 'ambient', color: '#ffffff', intensity: 0.35 },
      { id: 'key', type: 'directional', color: '#ffffff', intensity: 2.6, position: [6, 10, 6], castShadow: true },
      { id: 'fill', type: 'directional', color: '#cfe0ff', intensity: 0.9, position: [-7, 4, -3], castShadow: false },
      { id: 'rim', type: 'directional', color: '#ffe9c9', intensity: 0.7, position: [0, 5, -9], castShadow: false },
    ],
  },
  sunset: {
    label: 'Sunset',
    lights: [
      { id: 'ambient', type: 'ambient', color: '#ffb27a', intensity: 0.45 },
      { id: 'sun', type: 'directional', color: '#ff9a4d', intensity: 3.0, position: [-9, 5, 4], castShadow: true },
      { id: 'bounce', type: 'directional', color: '#6a8dff', intensity: 0.8, position: [6, 3, -6], castShadow: false },
      { id: 'glow', type: 'point', color: '#ff6a00', intensity: 25, position: [-4, 1.5, 3], distance: 30 },
    ],
  },
  cyberpunk: {
    label: 'Cyberpunk',
    lights: [
      { id: 'ambient', type: 'ambient', color: '#141428', intensity: 0.5 },
      { id: 'magenta', type: 'point', color: '#ff2d95', intensity: 60, position: [-4.5, 3.5, 2.5], distance: 40 },
      { id: 'cyan', type: 'point', color: '#2de1ff', intensity: 60, position: [4.5, 3.5, -2.5], distance: 40 },
      { id: 'top', type: 'directional', color: '#7b2dff', intensity: 0.7, position: [0, 9, 0], castShadow: false },
    ],
  },
  flat: {
    label: 'Flat',
    lights: [
      { id: 'ambient', type: 'ambient', color: '#ffffff', intensity: 0.9 },
      { id: 'hemi', type: 'hemisphere', color: '#ffffff', groundColor: '#8a8a8a', intensity: 0.7 },
      { id: 'front', type: 'directional', color: '#ffffff', intensity: 1.1, position: [0, 4, 8], castShadow: false },
    ],
  },
}

/** Returns the baked light rig for a preset. */
export function getPresetLights(preset: LightingPreset | undefined): LightConfig[] {
  return (LIGHTING_PRESETS[preset ?? 'studio'] ?? LIGHTING_PRESETS.studio).lights.map((l) => ({ ...l }))
}

const SHADOW_MAP_SIZE = 1024

/**
 * Build a three.js light group from light configs.
 * Directional/spot lights get a target object at `target`.
 */
export function buildLights(lights: LightConfig[]): THREE.Group {
  const group = new THREE.Group()
  group.name = '__lights__'

  for (const cfg of lights) {
    const color = new THREE.Color(cfg.color ?? '#ffffff')
    const intensity = cfg.intensity ?? defaultIntensity(cfg.type)
    let light: THREE.Light

    switch (cfg.type) {
      case 'ambient':
        light = new THREE.AmbientLight(color, intensity)
        break
      case 'hemisphere':
        light = new THREE.HemisphereLight(color, new THREE.Color(cfg.groundColor ?? '#8a8a8a'), intensity)
        break
      case 'point':
        light = new THREE.PointLight(color, intensity, cfg.distance ?? 0)
        break
      case 'spot': {
        const spot = new THREE.SpotLight(color, intensity, cfg.distance ?? 0, cfg.angle ?? Math.PI / 6, cfg.penumbra ?? 0.35)
        light = spot
        break
      }
      case 'directional':
      default:
        light = new THREE.DirectionalLight(color, intensity)
        break
    }

    light.name = cfg.id ?? cfg.type

    if (cfg.type === 'directional' || cfg.type === 'point' || cfg.type === 'spot') {
      light.position.fromArray(cfg.position ?? [4, 6, 4])
    }

    const wantsShadow = cfg.castShadow ?? (cfg.type === 'directional' || cfg.type === 'spot')
    if (wantsShadow && light.shadow) {
      light.castShadow = true
      const shadow = light.shadow
      shadow.mapSize.set(SHADOW_MAP_SIZE, SHADOW_MAP_SIZE)
      shadow.bias = -0.0005
      shadow.normalBias = 0.02
      if (light instanceof THREE.DirectionalLight || light instanceof THREE.SpotLight) {
        const sc = shadow.camera as THREE.OrthographicCamera | THREE.PerspectiveCamera
        sc.near = 0.5
        sc.far = 60
        if (light instanceof THREE.DirectionalLight) {
          const cam = shadow.camera as THREE.OrthographicCamera
          cam.left = -18
          cam.right = 18
          cam.top = 18
          cam.bottom = -18
          cam.updateProjectionMatrix()
        }
      }
    }

    if ((cfg.type === 'directional' || cfg.type === 'spot') && light instanceof THREE.DirectionalLight) {
      light.target.position.fromArray(cfg.target ?? [0, 0, 0])
      light.target.updateMatrixWorld()
      group.add(light.target)
    } else if (cfg.type === 'spot' && light instanceof THREE.SpotLight) {
      light.target.position.fromArray(cfg.target ?? [0, 0, 0])
      light.target.updateMatrixWorld()
      group.add(light.target)
    }

    group.add(light)
  }

  return group
}

function defaultIntensity(type: LightConfig['type']): number {
  switch (type) {
    case 'ambient':
      return 0.4
    case 'hemisphere':
      return 0.6
    case 'point':
      return 40
    case 'spot':
      return 60
    case 'directional':
    default:
      return 2
  }
}

/** Dispose any shadow maps owned by a light group. */
export function disposeLights(group: THREE.Group) {
  group.traverse((o) => {
    const light = o as THREE.Light
    if (light.isLight && light.shadow) {
      light.shadow.map?.dispose()
    }
  })
}
