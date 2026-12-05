#!/usr/bin/env node
/**
 * generate-templates.mjs — writes the two ready-to-play demo scenes into
 * public/templates/. Run with:  npm run gen:templates  (or node directly)
 *
 * Keeping generation as code (instead of hand-written JSON) means the
 * orbiting keyframes are mathematically correct circles.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
const outDir = join(__dirname, '..', 'public', 'templates')
mkdirSync(outDir, { recursive: true })

const round = (n) => Math.round(n * 1e4) / 1e4
const v3 = (x, y, z) => [round(x), round(y), round(z)]

/* ------------------------------------------------------------------ */
/* Demo 1 — Orbital Cubes                                              */
/* ------------------------------------------------------------------ */

function orbitalCubes() {
  const duration = 8
  const fps = 30
  const radius = 4.2
  const steps = 8 // keyframes around the circle (closing loop)
  const objects = []

  // central glowing sphere
  objects.push({
    id: 'core',
    type: 'sphere',
    name: 'Energy Core',
    position: [0, 1.1, 0],
    geometry: { radius: 0.9, widthSegments: 48, heightSegments: 24 },
    material: { color: '#12121a', roughness: 0.2, metalness: 0.6, emissive: '#ff7a1a', emissiveIntensity: 2.4 },
    animation: {
      scale: [
        { time: 0, value: [1, 1, 1], easing: 'bezier' },
        { time: duration / 2, value: [1.18, 1.18, 1.18], easing: 'bezier' },
        { time: duration, value: [1, 1, 1], easing: 'bezier' },
      ],
    },
  })

  // 8 orbiting cubes at 45° phases
  for (let i = 0; i < steps; i++) {
    const phase = (i / steps) * Math.PI * 2
    const hue = i / steps
    const keyframes = []
    for (let s = 0; s <= steps; s++) {
      const a = phase + (s / steps) * Math.PI * 2
      const y = 1.1 + Math.sin(a * 2 + phase) * 0.75
      keyframes.push({
        time: round((s / steps) * duration),
        value: v3(Math.cos(a) * radius, y, Math.sin(a) * radius),
        easing: 'bezier',
      })
    }
    objects.push({
      id: `cube_${i + 1}`,
      type: 'box',
      name: `Orbiter ${i + 1}`,
      position: keyframes[0].value,
      scale: [0.55, 0.55, 0.55],
      material: {
        color: hsl(hue, 0.65, 0.55),
        roughness: 0.35,
        metalness: 0.35,
        emissive: hsl(hue, 0.8, 0.35),
        emissiveIntensity: 0.55,
      },
      animation: {
        position: keyframes,
        rotation: [
          { time: 0, value: [0, 0, 0], easing: 'linear' },
          { time: duration, value: [Math.PI * 2, Math.PI * 2, 0], easing: 'linear' },
        ],
      },
    })
  }

  // ground disc (subtle, receives shadows)
  objects.push({
    id: 'ground',
    type: 'plane',
    name: 'Ground',
    position: [0, 0, 0],
    rotation: [-Math.PI / 2, 0, 0],
    scale: [30, 30, 1],
    material: { color: '#17171d', roughness: 0.95, metalness: 0 },
    castShadow: false,
    receiveShadow: true,
  })

  return {
    version: 1,
    name: 'Orbital Cubes',
    settings: {
      fps,
      duration,
      width: 1280,
      height: 720,
      background: '#0d0d12',
      lighting: 'studio',
      shadow: true,
    },
    camera: {
      position: [8.5, 5.5, 9.5],
      target: [0, 1.1, 0],
      fov: 45,
      animation: {
        position: [
          { time: 0, value: [8.5, 5.5, 9.5], easing: 'bezier' },
          { time: duration / 2, value: [-8.5, 6.5, 9.5], easing: 'bezier' },
          { time: duration, value: [8.5, 5.5, 9.5], easing: 'bezier' },
        ],
      },
    },
    objects,
  }
}

/* ------------------------------------------------------------------ */
/* Demo 2 — Neon Showcase (camera cuts + text + fade)                  */
/* ------------------------------------------------------------------ */

function neonShowcase() {
  const duration = 8
  const fps = 30

  return {
    version: 1,
    name: 'Neon Showcase',
    settings: {
      fps,
      duration,
      width: 1280,
      height: 720,
      background: '#07070d',
      lighting: 'cyberpunk',
      shadow: true,
    },
    camera: {
      position: [6, 3, 8],
      target: [0, 1, 0],
      fov: 50,
    },
    cameraCuts: [
      { time: 0, position: [7.5, 3.4, 7.5], target: [0, 1, 0], fov: 48 },
      { time: 3, position: [0, 1.6, 6.4], target: [0, 1.1, 0], fov: 38 },
      { time: 5.5, position: [3.5, 7.5, 3.5], target: [0, 0.6, 0], fov: 55 },
    ],
    objects: [
      {
        id: 'floor',
        type: 'plane',
        name: 'Neon Floor',
        position: [0, 0, 0],
        rotation: [-Math.PI / 2, 0, 0],
        scale: [40, 40, 1],
        material: { color: '#0b0b12', roughness: 0.35, metalness: 0.85 },
        castShadow: false,
        receiveShadow: true,
      },
      {
        id: 'title',
        type: 'text',
        name: 'Title',
        position: [0, 2.6, 0],
        geometry: { text: 'NEON', size: 1.35, depth: 0.28, bevel: false },
        material: { color: '#ff2d95', emissive: '#ff2d95', emissiveIntensity: 2.2, roughness: 0.3, metalness: 0.2 },
        animation: {
          opacity: [
            { time: 0, value: 0.15, easing: 'bezier' },
            { time: 1.2, value: 1, easing: 'bezier' },
            { time: 6.4, value: 1, easing: 'bezier' },
            { time: 7.8, value: 0.15, easing: 'bezier' },
          ],
        },
      },
      {
        id: 'knot',
        type: 'torus',
        name: 'Torus Knot',
        position: [0, 1.1, 0],
        scale: [1.6, 1.6, 1.6],
        geometry: { radius: 0.8, tube: 0.26, tubularSegments: 96, radialSegments: 20 },
        material: { color: '#101018', roughness: 0.15, metalness: 0.95, emissive: '#2de1ff', emissiveIntensity: 0.9 },
        animation: {
          rotation: [
            { time: 0, value: [0, 0, 0], easing: 'linear' },
            { time: duration, value: [Math.PI * 2, Math.PI * 4, 0], easing: 'linear' },
          ],
          position: [
            { time: 0, value: [0, 1.1, 0], easing: 'bezier' },
            { time: duration / 2, value: [0, 1.7, 0], easing: 'bezier' },
            { time: duration, value: [0, 1.1, 0], easing: 'bezier' },
          ],
        },
      },
      {
        id: 'orb_left',
        type: 'sphere',
        name: 'Pink Orb',
        position: [-2.6, 0.7, 1.2],
        geometry: { radius: 0.7 },
        material: { color: '#140a12', roughness: 0.25, metalness: 0.4, emissive: '#ff2d95', emissiveIntensity: 1.6 },
        animation: {
          position: [
            { time: 0, value: [-2.6, 0.7, 1.2], easing: 'bezier' },
            { time: 2, value: [-2.6, 1.5, 1.2], easing: 'bezier' },
            { time: 4, value: [-2.6, 0.7, 1.2], easing: 'bezier' },
            { time: 6, value: [-2.6, 1.5, 1.2], easing: 'bezier' },
            { time: 8, value: [-2.6, 0.7, 1.2], easing: 'bezier' },
          ],
        },
      },
      {
        id: 'orb_right',
        type: 'sphere',
        name: 'Cyan Orb',
        position: [2.6, 0.7, -1.2],
        geometry: { radius: 0.7 },
        material: { color: '#0a1416', roughness: 0.25, metalness: 0.4, emissive: '#2de1ff', emissiveIntensity: 1.6 },
        animation: {
          position: [
            { time: 0, value: [2.6, 1.5, -1.2], easing: 'bezier' },
            { time: 2, value: [2.6, 0.7, -1.2], easing: 'bezier' },
            { time: 4, value: [2.6, 1.5, -1.2], easing: 'bezier' },
            { time: 6, value: [2.6, 0.7, -1.2], easing: 'bezier' },
            { time: 8, value: [2.6, 1.5, -1.2], easing: 'bezier' },
          ],
        },
      },
      {
        id: 'pillar_a',
        type: 'cylinder',
        name: 'Pillar L',
        position: [-4.4, 1.5, -3],
        scale: [0.35, 3, 0.35],
        material: { color: '#12121c', roughness: 0.4, metalness: 0.8, emissive: '#7b2dff', emissiveIntensity: 0.8 },
      },
      {
        id: 'pillar_b',
        type: 'cylinder',
        name: 'Pillar R',
        position: [4.4, 1.5, -3],
        scale: [0.35, 3, 0.35],
        material: { color: '#12121c', roughness: 0.4, metalness: 0.8, emissive: '#7b2dff', emissiveIntensity: 0.8 },
      },
    ],
  }
}

/* ------------------------------------------------------------------ */
/* Demo 3 — Explainer (vertical 9:16, drivers + HUD + captions)        */
/* ------------------------------------------------------------------ */

function explainerDemo() {
  const duration = 8
  const fps = 30

  return {
    version: 1,
    name: 'Explainer Demo (9:16)',
    settings: {
      fps,
      duration,
      width: 1080,
      height: 1920,
      background: '#0b0d14',
      lighting: 'studio',
      shadow: true,
    },
    camera: { position: [0, 2.6, 8.2], target: [0, 1.5, 0], fov: 45 },
    cameraCuts: [{ time: 4.5, position: [0, 1.9, 5.2], target: [0, 1.4, 0], fov: 42 }],
    objects: [
      {
        id: 'ground',
        type: 'plane',
        name: 'Ground',
        position: [0, 0, 0],
        rotation: [-Math.PI / 2, 0, 0],
        geometry: { width: 16, height: 16 },
        material: { color: '#14161f', roughness: 0.95, metalness: 0 },
      },
      {
        id: 'core',
        type: 'sphere',
        name: 'Core (toon + keys + spin)',
        position: [0, 1.5, 0],
        geometry: { radius: 0.85, widthSegments: 40, heightSegments: 20 },
        material: {
          color: '#ff7a1a',
          shading: 'toon',
          outline: { color: '#141018', thickness: 0.035 },
          emissive: '#ff5500',
          emissiveIntensity: 0.6,
        },
        drivers: [{ type: 'spin', axis: 'y', speed: 0.7 }],
        animation: {
          scale: [
            { time: 0, value: [1, 1, 1], easing: 'bezier' },
            { time: duration / 2, value: [1.12, 1.12, 1.12], easing: 'bezier' },
            { time: duration, value: [1, 1, 1], easing: 'bezier' },
          ],
        },
      },
      {
        id: 'shell',
        type: 'sphere',
        name: 'Ghost cutaway shell',
        position: [0, 1.5, 0],
        geometry: { radius: 1.35, widthSegments: 32, heightSegments: 16 },
        material: { color: '#38e6ff', ghost: 0.75 },
        drivers: [{ type: 'oscillate', prop: 'position', axis: 'y', amp: 0.12, freq: 0.45 }],
        animation: {
          ghost: [
            { time: 0, value: 0.8 },
            { time: 3, value: 0.12 },
            { time: duration, value: 0.35 },
          ],
        },
      },
      {
        id: 'satellite',
        type: 'box',
        name: 'Orbiting satellite (driver + lookAt)',
        position: [3, 1.5, 0],
        scale: [0.55, 0.3, 0.3],
        geometry: { width: 1, height: 1, depth: 1 },
        material: { color: '#9be7ff', roughness: 0.3, metalness: 0.4, emissive: '#1b6f8a', emissiveIntensity: 0.8 },
        drivers: [{ type: 'orbit', center: [0, 1.5, 0], radius: 3.1, speed: 0.9 }],
        constraints: [{ type: 'lookAt', targetId: 'core' }],
      },
      {
        id: 'arrowUp',
        type: 'arrow',
        name: 'Bounce arrow (driver)',
        position: [-2.9, 0.55, 1.4],
        geometry: { length: 1.4, headLength: 0.45, headRadius: 0.2, radius: 0.08 },
        material: { color: '#ffe566', shading: 'toon', outline: { color: '#141018', thickness: 0.03 } },
        drivers: [{ type: 'bounce', amp: 0.5, freq: 1.1 }],
      },
      {
        id: 'arc',
        type: 'dashedArc',
        name: 'Progress arc (keyframed reveal)',
        geometry: {
          from: [-3.6, 0.35, 0.6],
          to: [3.6, 0.35, 0.6],
          arcHeight: 2.9,
          dashes: 20,
          tube: 0.05,
          colorA: '#ffffff',
          colorB: '#ff7a1a',
        },
        material: { color: '#ffffff' },
        animation: {
          progress: [
            { time: 0.4, value: 0 },
            { time: 4.2, value: 1 },
          ],
        },
      },
      {
        id: 'sparks',
        type: 'emitter',
        name: 'Spark emitter (deterministic)',
        position: [0, 2.9, 0],
        geometry: {
          count: 150,
          shape: 'sphere',
          velocity: [0, 1.4, 0],
          spread: 0.55,
          gravity: -3.4,
          colorStart: '#ffd54a',
          colorEnd: '#ff4a2d',
          lifetime: 1.7,
          particleSize: 0.075,
          seed: 7,
        },
      },
      {
        id: 'sign',
        type: 'box',
        name: 'Hinged sign (pivot + loop keys)',
        position: [-1.7, 0.9, -0.8],
        geometry: { width: 1.5, height: 0.75, depth: 0.1 },
        material: { color: '#23263a', roughness: 0.7, emissive: '#2c3350', emissiveIntensity: 0.5 },
        constraints: [{ type: 'pivot', offset: [0, 0.6, 0] }],
        animation: {
          rotation: {
            keyframes: [
              { time: 0, value: [0, -0.55, 0], easing: 'bezier' },
              { time: 2, value: [0, 0.55, 0], easing: 'bezier' },
            ],
            loop: true,
          },
        },
      },
    ],
    overlays: [
      { id: 'banner1', type: 'stepBanner', start: 0.3, end: 4.4, step: 1, text: 'DRIVERS REPLACE KEYFRAMES' },
      { id: 'banner2', type: 'stepBanner', start: 4.5, end: 7.8, step: 2, text: 'HUD + CAPTIONS + CUTS' },
      { id: 'pill', type: 'calloutPill', start: 1.4, end: 4.2, text: 'One orbit rule = 100s of keys', anchor: [50, 24] },
      { id: 'point', type: 'pointerArrow', start: 4.8, end: 7.4, targetObjectId: 'core', color: '#ffe566' },
      { id: 'clock', type: 'timer', start: 0, end: duration, anchor: [6, 6], format: 'mm:ss' },
    ],
    captions: {
      words: [
        { text: 'This', start: 0.2, end: 0.5 },
        { text: 'whole', start: 0.5, end: 0.9 },
        { text: 'explainer', start: 0.9, end: 1.5 },
        { text: 'runs', start: 1.5, end: 1.9 },
        { text: 'on', start: 1.9, end: 2.2 },
        { text: 'declarative', start: 2.2, end: 3.0 },
        { text: 'JSON', start: 3.0, end: 3.5 },
        { text: '—', start: 3.5, end: 3.8 },
        { text: 'drivers,', start: 3.8, end: 4.4 },
        { text: 'ghost', start: 4.4, end: 4.9 },
        { text: 'cutaways,', start: 4.9, end: 5.6 },
        { text: 'emitters', start: 5.6, end: 6.3 },
        { text: 'and', start: 6.3, end: 6.6 },
        { text: 'captions.', start: 6.6, end: 7.4 },
      ],
      highlightColor: '#ffe566',
      fontSize: 78,
      yPercent: 74,
    },
  }
}

/* ------------------------------------------------------------------ */

function hsl(h, s, l) {
  const a = s * Math.min(l, 1 - l)
  const f = (n) => {
    const k = (n + h * 12) % 12
    return round(255 * (l - a * Math.max(-1, Math.min(k - 3, Math.min(9 - k, 1)))))
  }
  const hex = (n) => n.toString(16).padStart(2, '0')
  return `#${hex(f(0))}${hex(f(8))}${hex(f(4))}`
}

const scenes = [
  ['orbital-cubes.json', orbitalCubes()],
  ['neon-showcase.json', neonShowcase()],
  ['explainer-demo.json', explainerDemo()],
]

for (const [name, scene] of scenes) {
  const path = join(outDir, name)
  writeFileSync(path, JSON.stringify(scene, null, 2) + '\n')
  console.log(`✓ wrote public/templates/${name} (${scene.objects.length} objects)`)
}
