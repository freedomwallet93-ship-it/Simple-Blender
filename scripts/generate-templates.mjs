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
]

for (const [name, scene] of scenes) {
  const path = join(outDir, name)
  writeFileSync(path, JSON.stringify(scene, null, 2) + '\n')
  console.log(`✓ wrote public/templates/${name} (${scene.objects.length} objects)`)
}
