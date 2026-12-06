#!/usr/bin/env node
/**
 * test-engine.mjs — headless unit tests for the pure engine layer.
 *
 * No GPU, no browser, no display required. Uses esbuild to bundle the TypeScript
 * engine modules on the fly, then runs assertions in plain Node.
 *
 * Node 18 fix: bundled modules are written with a `.mjs` extension so Node always
 * parses them as ESM. Writing them as `.js` breaks on Node 18, which treats
 * `.js` as CommonJS (no package.json "type":"module" here) and throws
 * `SyntaxError: Unexpected token 'export'`.
 *
 * Run: npm test   (or: node scripts/test-engine.mjs)
 */
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import * as THREE from 'three'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'sbl-test-'))

await esbuild.build({
  // named entryPoints → flat output (array form nests under the common base dir)
  entryPoints: {
    animation: 'src/engine/animation.ts',
    sceneSchema: 'src/schema/sceneSchema.ts',
    buildSceneGraph: 'src/engine/buildSceneGraph.ts',
    overlays: 'src/engine/overlays.ts',
    characterEngine: 'src/engine/characterEngine.ts',
    composer: 'src/composer/ComposerClipBuilder.ts',
    automap: 'src/retarget/bone-automap/BoneAutoMapper.ts',
  },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outdir: OUT,
  outExtension: { '.js': '.mjs' }, // Node 18+: force ESM regardless of package type
  // import.meta.env only exists under Vite — stub BASE_URL for Node
  define: { 'import.meta.env.BASE_URL': '"/"' },
  logLevel: 'silent',
})

const animation = await import('file://' + path.join(OUT, 'animation.mjs'))
const schema = await import('file://' + path.join(OUT, 'sceneSchema.mjs'))
const graph = await import('file://' + path.join(OUT, 'buildSceneGraph.mjs'))
const overlays = await import('file://' + path.join(OUT, 'overlays.mjs'))
const character = await import('file://' + path.join(OUT, 'characterEngine.mjs'))
const composer = await import('file://' + path.join(OUT, 'composer.mjs'))
const automap = await import('file://' + path.join(OUT, 'automap.mjs'))

const { sampleVec3, sampleNumber, sampleTrack, evalDriver, combineEffects, findKeyframeIndex, upsertKeyframe, removeKeyframeAt, trackHasKeys, sortTrack } = animation
const { validateScene, unwrapTrack, parseScene, withSceneDefaults } = schema

/** validateScene errors for a scene (assert helpers work on arrays). */
const errs = (scene) => validateScene(scene).errors

/** Minimal valid scene — settings carry fps/duration/width/height. */
const baseScene = (over = {}) => ({
  version: 1,
  settings: { fps: 30, duration: 5, width: 1080, height: 1920 },
  camera: { position: [0, 1, 5], target: [0, 0, 0] },
  objects: [],
  ...over,
})

let passed = 0
let failed = 0
function t(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (e) {
    failed++
    console.error(`  ✗ ${name}`)
    console.error(`    ${e && e.message ? e.message.split('\n')[0] : e}`)
  }
}

/* ---------------- animation ---------------- */

console.log('\nanimation:')

t('empty track → undefined (caller falls back to rest value)', () => {
  assert.equal(sampleVec3(undefined, 5), undefined)
  assert.equal(sampleVec3([], 5), undefined)
  assert.equal(sampleNumber(undefined, 5), undefined)
})

t('exact keyframe hit → value', () => {
  const track = [
    { time: 0, value: [0, 0, 0] },
    { time: 2, value: [0, 4, 0] },
  ]
  assert.deepEqual(sampleVec3(track, 2), [0, 4, 0])
})

t('midpoint → linear interpolation', () => {
  const track = [
    { time: 0, value: [0, 0, 0] },
    { time: 2, value: [0, 4, 0] },
  ]
  const [x, y, z] = sampleVec3(track, 1)
  assert.ok(Math.abs(y - 2) < 1e-9, `y=${y}`)
  assert.equal(x, 0)
  assert.equal(z, 0)
})

t('clamped before first / after last (no loop)', () => {
  const track = [
    { time: 1, value: [5, 5, 5] },
    { time: 3, value: [7, 7, 7] },
  ]
  assert.deepEqual(sampleVec3(track, -10), [5, 5, 5])
  assert.deepEqual(sampleVec3(track, 99), [7, 7, 7])
})

t('loop:true wraps time into [first, last)', () => {
  const track = {
    keyframes: [
      { time: 0, value: [0, 0, 0] },
      { time: 2, value: [0, 4, 0] },
    ],
    loop: true,
  }
  const [, y] = sampleVec3(track, 3) // 3 → 1 → y=2
  assert.ok(Math.abs(y - 2) < 1e-9, `t=3 y=${y}`)
  const [, y2] = sampleVec3(track, 5) // 5 → 1 → y=2
  assert.ok(Math.abs(y2 - 2) < 1e-9, `t=5 y=${y2}`)
  const [, y3] = sampleVec3(track, 2) // t=last wraps to first → y=0
  assert.ok(Math.abs(y3 - 0) < 1e-9, `t=2 y=${y3}`)
})

t('scalar easing: step holds previous, bezier eases', () => {
  const step = sampleNumber(
    [
      { time: 0, value: 0, easing: 'step' },
      { time: 1, value: 10 },
    ],
    0.5,
  )
  assert.equal(step, 0, 'step holds previous value until next key')
  const bez = sampleNumber(
    [
      { time: 0, value: 0, easing: 'bezier' },
      { time: 1, value: 10 },
    ],
    0.5,
  )
  assert.ok(bez > 0 && bez < 10, `bezier mid = ${bez}`)
})

t('scalar channel before/after keys', () => {
  const track = [
    { time: 1, value: 5 },
    { time: 3, value: 7 },
  ]
  assert.equal(sampleNumber(track, 0), 5)
  assert.equal(sampleNumber(track, 9), 7)
})

t('drivers: spin / oscillate / orbit / bounce (closed-form)', () => {
  const spin = evalDriver({ type: 'spin', axis: 'y', speed: Math.PI }, 1)
  assert.ok(Math.abs(spin.rotationDelta[1] - Math.PI) < 1e-9, `spin y=${spin.rotationDelta[1]}`)

  const osc0 = evalDriver({ type: 'oscillate', prop: 'position', axis: 'y', amp: 2, freq: 1 }, 0)
  assert.ok(Math.abs(osc0.positionDelta[1]) < 1e-9, `osc t0=${osc0.positionDelta[1]}`)
  const oscQ = evalDriver({ type: 'oscillate', prop: 'position', axis: 'y', amp: 2, freq: 1 }, 0.25)
  assert.ok(Math.abs(oscQ.positionDelta[1] - 2) < 1e-6, `osc quarter=${oscQ.positionDelta[1]}`)

  // axis y (default): x = cx + cos(θ)r, z = cz + sin(θ)r
  const orb = evalDriver({ type: 'orbit', center: [1, 2, 3], radius: 4, speed: Math.PI / 2 }, 1)
  assert.ok(Math.abs(orb.positionAbsolute[0] - 1) < 1e-6, `orb x=${orb.positionAbsolute[0]}`)
  assert.ok(Math.abs(orb.positionAbsolute[1] - 2) < 1e-6, `orb y=${orb.positionAbsolute[1]}`)
  assert.ok(Math.abs(orb.positionAbsolute[2] - 7) < 1e-6, `orb z=${orb.positionAbsolute[2]}`)

  const bounce1 = evalDriver({ type: 'bounce', amp: 2, freq: 1 }, 1)
  assert.ok(Math.abs(bounce1.positionDelta[1]) < 1e-6, `bounce t1=${bounce1.positionDelta[1]}`)
  const bouncePk = evalDriver({ type: 'bounce', amp: 2, freq: 1 }, 0.5)
  assert.ok(bouncePk.positionDelta[1] > 1.9, `bounce peak=${bouncePk.positionDelta[1]}`)
})

t('combineEffects: deltas sum, last positionAbsolute wins', () => {
  const out = combineEffects([
    { positionDelta: [0, 2, 0] },
    { rotationDelta: [0, Math.PI, 0] },
    { positionDelta: [0, 0, 3] },
    { positionAbsolute: [9, 9, 9] },
    { positionAbsolute: [1, 2, 3] },
  ])
  assert.deepEqual(out.positionDelta, [0, 2, 3])
  assert.ok(Math.abs(out.rotationDelta[1] - Math.PI) < 1e-9)
  assert.deepEqual(out.positionAbsolute, [1, 2, 3])
})

t('upsertKeyframe replaces in place + sorts (immutably)', () => {
  const kf = [
    { time: 0, value: 0 },
    { time: 1, value: 10 },
  ]
  const out = upsertKeyframe(kf, 1, 99)
  assert.equal(out.length, 2)
  assert.equal(out[1].value, 99)
  assert.equal(kf[1].value, 10, 'original untouched')
  const out2 = upsertKeyframe(out, 0.5, 5, 'step')
  assert.equal(out2.length, 3)
  assert.equal(out2[1].time, 0.5)
  assert.equal(out2[1].easing, 'step')
})

t('removeKeyframeAt + findKeyframeIndex + trackHasKeys', () => {
  const kf = [
    { time: 0, value: 0 },
    { time: 1, value: 10 },
    { time: 2, value: 20 },
  ]
  assert.equal(findKeyframeIndex(kf, 1), 1)
  assert.equal(findKeyframeIndex(kf, 1.5), -1)
  const removed = removeKeyframeAt(kf, 1)
  assert.equal(removed.length, 2)
  assert.equal(kf.length, 3, 'original untouched')
  assert.equal(trackHasKeys(undefined), false)
  assert.equal(trackHasKeys([]), false)
  assert.equal(trackHasKeys([{ time: 0, value: 0 }]), true)
  assert.equal(trackHasKeys({ keyframes: [], loop: true }), false)
  assert.equal(trackHasKeys({ keyframes: [{ time: 0, value: 0 }] }), true)
})

t('sortTrack returns sorted copy', () => {
  const sorted = sortTrack([
    { time: 2, value: 0 },
    { time: 0, value: 0 },
    { time: 1, value: 0 },
  ])
  assert.deepEqual(sorted.map((k) => k.time), [0, 1, 2])
})

t('sampleTrack handles wrapped {keyframes, loop} tracks', () => {
  const track = { keyframes: [{ time: 0, value: 1 }, { time: 2, value: 3 }], loop: true }
  assert.equal(sampleTrack(track, 0), 1)
  assert.equal(sampleTrack(track, 1), 2)
  assert.equal(sampleTrack(track, 3), 2) // wrapped to t=1
})

/* ---------------- schema ---------------- */

console.log('\nschema:')

t('valid minimal scene → ok:true, zero errors', () => {
  const r = validateScene(baseScene())
  assert.equal(r.ok, true, JSON.stringify(r.errors))
  assert.deepEqual(r.errors, [])
})

t('duration ≤ 0 fails (settings.duration)', () => {
  const r = validateScene(baseScene({ settings: { fps: 30, duration: 0, width: 100, height: 100 } }))
  assert.ok(r.errors.some((e) => e.path === 'settings.duration'), JSON.stringify(r.errors))
  assert.equal(r.ok, false)
})

t('missing camera fails', () => {
  const r = validateScene({ version: 1, settings: { duration: 5 }, objects: [] })
  assert.ok(r.errors.some((e) => e.path === 'camera'), JSON.stringify(r.errors))
})

t('duplicate ids fail', () => {
  const r = validateScene(
    baseScene({
      objects: [
        { id: 'a', type: 'box', position: [0, 0, 0] },
        { id: 'a', type: 'sphere', position: [2, 0, 0] },
      ],
    }),
  )
  assert.ok(r.errors.some((e) => e.path === 'objects[1].id' && /duplicate/i.test(e.message)), JSON.stringify(r.errors))
})

t('unknown type fails', () => {
  const r = validateScene(baseScene({ objects: [{ id: 'a', type: 'wormhole' }] }))
  assert.ok(r.errors.some((e) => e.path === 'objects[0].type' && /type must be one of/.test(e.message)), JSON.stringify(r.errors))
})

t('unknown animation channel fails', () => {
  const r = validateScene(baseScene({ objects: [{ id: 'a', type: 'box', animation: { velocity: [{ time: 0, value: [0, 0, 0] }] } }] }))
  assert.ok(r.errors.some((e) => /Unknown animation channel/.test(e.message)), JSON.stringify(r.errors))
})

t('arrow + bounce driver validates', () => {
  const r = validateScene(
    baseScene({
      objects: [
        {
          id: 'a',
          type: 'arrow',
          geometry: { length: 2, headLength: 0.4, headRadius: 0.15, radius: 0.06 },
          drivers: [{ type: 'bounce', amp: 0.5, freq: 1 }],
        },
      ],
    }),
  )
  assert.deepEqual(r.errors, [])
})

t('dashedArc: from/to optional (builder defaults), bad types rejected', () => {
  const ok = validateScene(baseScene({ objects: [{ id: 'a', type: 'dashedArc', geometry: { arcHeight: 1 } }] }))
  assert.deepEqual(ok.errors, [])
  const bad = validateScene(baseScene({ objects: [{ id: 'a', type: 'dashedArc', geometry: { from: 3, to: 'x' } }] }))
  assert.ok(bad.errors.some((e) => /from/.test(e.message)), JSON.stringify(bad.errors))
  assert.ok(bad.errors.some((e) => /to/.test(e.message)), JSON.stringify(bad.errors))
})

t('emitter validates + rejects negative count', () => {
  const ok = validateScene(baseScene({ objects: [{ id: 'p', type: 'emitter', geometry: { count: 100, lifetime: 1 } }] }))
  assert.deepEqual(ok.errors, [])
  const bad = validateScene(baseScene({ objects: [{ id: 'p', type: 'emitter', geometry: { count: -5 } }] }))
  assert.ok(bad.errors.length > 0)
})

t('lookAt target must exist', () => {
  const r = validateScene(baseScene({ objects: [{ id: 'a', type: 'box', constraints: [{ type: 'lookAt', targetId: 'ghost' }] }] }))
  assert.ok(r.errors.some((e) => /lookAt/.test(e.message)), JSON.stringify(r.errors))
})

t('track union: wrapped {keyframes,loop} and bare arrays both accepted', () => {
  const bare = validateScene(baseScene({ objects: [{ id: 'a', type: 'box', animation: { position: [{ time: 0, value: [0, 0, 0] }] } }] }))
  assert.deepEqual(bare.errors, [])
  const wrapped = validateScene(
    baseScene({ objects: [{ id: 'a', type: 'box', animation: { position: { keyframes: [{ time: 0, value: [0, 0, 0] }], loop: true } } }] }),
  )
  assert.deepEqual(wrapped.errors, [])
  // loop also accepted on scalar channels (wrapTime is generic)
  const scalarLoop = validateScene(baseScene({ objects: [{ id: 'a', type: 'box', animation: { opacity: { keyframes: [{ time: 0, value: 1 }], loop: true } } }] }))
  assert.deepEqual(scalarLoop.errors, [])
  // malformed loop flag still fails
  const bad = validateScene(baseScene({ objects: [{ id: 'a', type: 'box', animation: { opacity: { keyframes: [{ time: 0, value: 1 }], loop: 'yes' } } }] }))
  assert.ok(bad.errors.some((e) => /loop/.test(e.message)), JSON.stringify(bad.errors))
})

t('unwrapTrack handles both shapes + defaults loop=false', () => {
  assert.deepEqual(unwrapTrack([{ time: 0, value: 1 }]), { keyframes: [{ time: 0, value: 1 }], loop: false })
  assert.deepEqual(unwrapTrack({ keyframes: [{ time: 0, value: 1 }], loop: true }), { keyframes: [{ time: 0, value: 1 }], loop: true })
  assert.deepEqual(unwrapTrack(undefined), { keyframes: [], loop: false })
})

t('overlays + captions + audio + cameraCuts validate', () => {
  const r = validateScene(
    baseScene({
      settings: { fps: 30, duration: 6, width: 1080, height: 1920 },
      objects: [{ id: 'target', type: 'box' }],
      overlays: [
        { id: 'o1', type: 'calloutPill', start: 0, end: 2, text: 'Step 1', anchor: [50, 30] },
        { id: 'o2', type: 'pointerArrow', start: 1, end: 3, targetObjectId: 'target', color: '#ffcc00' },
        { id: 'o3', type: 'timer', start: 0, end: 6, format: 'mm:ss' },
      ],
      captions: {
        words: [
          { text: 'hello', start: 0, end: 1 },
          { text: 'world', start: 1, end: 2 },
        ],
        highlightColor: '#ffe566',
        fontSize: 72,
        yPercent: 72,
      },
      audio: [{ src: './audio/track.mp3', start: 0.5, volume: 0.8 }],
      cameraCuts: [{ time: 3, position: [4, 2, 4], target: [0, 0, 0] }],
    }),
  )
  assert.deepEqual(r.errors, [])
})

t('overlay with unknown targetObjectId fails', () => {
  const r = validateScene(baseScene({ overlays: [{ id: 'o1', type: 'pointerArrow', targetObjectId: 'nobody' }] }))
  assert.ok(r.errors.some((e) => /targetObjectId/.test(e.message)), JSON.stringify(r.errors))
})

t('toon shading + outline + ghost + clippingPlane + channels validate', () => {
  const r = validateScene(
    baseScene({
      objects: [
        {
          id: 'a',
          type: 'sphere',
          material: {
            shading: 'toon',
            outline: { color: '#000000', thickness: 0.03 },
            ghost: 0.5,
            clippingPlane: { normal: [0, 1, 0], constant: -1 },
          },
          animation: {
            ghost: [
              { time: 0, value: 0 },
              { time: 2, value: 1 },
            ],
            clip: [{ time: 0, value: 0 }],
            progress: [{ time: 0, value: 1 }],
          },
        },
      ],
    }),
  )
  assert.deepEqual(r.errors, [])
})

t('gltf fit/clip fields validate', () => {
  const r = validateScene(
    baseScene({
      objects: [{ id: 'm', type: 'gltf', src: './models/heart.glb', targetHeight: 2, autoGround: true, clip: 1, clipSpeed: 1.5, nodeName: 'Heart' }],
    }),
  )
  assert.deepEqual(r.errors, [])
})

t('parseScene rejects broken JSON gracefully', () => {
  const r = parseScene('{not json')
  assert.equal(r.ok, false)
  assert.ok(r.errors[0].message.includes('Invalid JSON'))
})

t('withSceneDefaults fills settings', () => {
  const doc = withSceneDefaults({ version: 1, camera: { position: [0, 0, 5], target: [0, 0, 0] }, objects: [] })
  assert.equal(doc.settings.duration, 5)
  assert.equal(doc.settings.fps, 30)
  assert.equal(doc.objects.length, 0)
})

/* ---------------- followPath + cameraShakes (PART 2.2) ---------------- */

console.log('\nfollowPath / cameraShakes:')

t('followPath starts at the first point', () => {
  const e = animation.evalDriver(
    { type: 'followPath', points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]], duration: 4 },
    0,
  )
  assert.ok(Array.isArray(e.positionAbsolute))
  assert.ok(Math.abs(e.positionAbsolute[0]) < 1e-6)
  assert.ok(Math.abs(e.positionAbsolute[2]) < 1e-6)
})

t('followPath reaches the last point at t=duration (loop:false)', () => {
  const e = animation.evalDriver(
    { type: 'followPath', points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]], duration: 4, loop: false },
    4,
  )
  assert.ok(Math.abs(e.positionAbsolute[0] - 10) < 1e-6, `x=${e.positionAbsolute[0]}`)
  assert.ok(Math.abs(e.positionAbsolute[2] - 10) < 1e-6, `z=${e.positionAbsolute[2]}`)
})

t('followPath mid-path is between the endpoints', () => {
  const e = animation.evalDriver(
    { type: 'followPath', points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]], duration: 4, loop: false },
    2,
  )
  const [x, , z] = e.positionAbsolute
  assert.ok(x > 0 && x <= 10 && z >= 0 && z <= 10, `mid=(${x},${z})`)
})

t('followPath orient yields a yaw rotationDelta', () => {
  const e = animation.evalDriver(
    { type: 'followPath', points: [[0, 0, 0], [10, 0, 0], [20, 0, 0]], duration: 4, orient: true },
    1,
  )
  assert.ok(e.rotationDelta, 'expected rotationDelta')
  assert.equal(e.rotationDelta.length, 3)
  // path runs along +Z→... tangent mostly +X here: yaw ≈ atan2(1,0) = π/2
  assert.ok(Math.abs(Math.abs(e.rotationDelta[1]) - Math.PI / 2) < 0.4, `yaw=${e.rotationDelta[1]}`)
})

t('followPath wraps by default (loop !== false)', () => {
  const a = animation.evalDriver(
    { type: 'followPath', points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]], duration: 4 },
    1,
  )
  const b = animation.evalDriver(
    { type: 'followPath', points: [[0, 0, 0], [10, 0, 0], [10, 0, 10]], duration: 4 },
    5,
  )
  for (let i = 0; i < 3; i++) assert.ok(Math.abs(a.positionAbsolute[i] - b.positionAbsolute[i]) < 1e-9)
})

t('followPath rejects degenerate input', () => {
  assert.deepEqual(animation.evalDriver({ type: 'followPath', points: [[0, 0, 0]], duration: 4 }, 1), {})
  assert.deepEqual(animation.evalDriver({ type: 'followPath', points: [[0, 0, 0], [1, 0, 0]], duration: 0 }, 1), {})
})

t('cameraShakeOffset is zero outside active windows', () => {
  const shakes = [{ time: 1, duration: 1, intensity: 0.5 }]
  assert.deepEqual(animation.cameraShakeOffset(shakes, 0), [0, 0, 0])
  assert.deepEqual(animation.cameraShakeOffset(shakes, 2.5), [0, 0, 0])
  assert.deepEqual(animation.cameraShakeOffset([], 1), [0, 0, 0])
})

t('cameraShakeOffset starts at zero and peaks mid-shake', () => {
  const shakes = [{ time: 1, duration: 1, intensity: 0.5 }]
  const atStart = animation.cameraShakeOffset(shakes, 1)
  for (const v of atStart) assert.ok(Math.abs(v) < 1e-9, `start=${v}`)
  const mid = animation.cameraShakeOffset(shakes, 1.3)
  const mag = Math.hypot(mid[0], mid[1], mid[2])
  assert.ok(mag > 1e-4 && mag < 0.5, `mid magnitude=${mag}`)
})

t('cameraShakeOffset stacks multiple shakes', () => {
  const one = animation.cameraShakeOffset([{ time: 1, duration: 1, intensity: 0.5 }], 1.3)
  const two = animation.cameraShakeOffset(
    [{ time: 1, duration: 1, intensity: 0.5 }, { time: 1, duration: 1, intensity: 0.5 }],
    1.3,
  )
  assert.ok(Math.abs(two[0] - 2 * one[0]) < 1e-9)
})

/* ---------------- nodeAnimations (PART 2.2) ---------------- */

console.log('\nnodeAnimations:')

t('nodeAnimations sample child node transforms per frame', () => {
  const doc = schema.createDefaultScene()
  doc.objects = [
    {
      id: 'char',
      type: 'gltf',
      src: 'x.glb',
      nodeAnimations: {
        Head: {
          position: {
            keyframes: [
              { time: 0, value: [0, 0, 0] },
              { time: 2, value: [0, 1, 0] },
            ],
          },
          loop: false,
        },
      },
    },
  ]
  const root = new THREE.Group()
  root.name = 'char'
  root.userData.sceneObject = true
  root.userData.id = 'char'
  const head = new THREE.Object3D()
  head.name = 'Head'
  root.add(head)
  root.userData.nodeAnims = [{ node: head, tracks: doc.objects[0].nodeAnimations.Head }]

  graph.applyTimeToRoot(root, null, doc, 1)
  assert.ok(Math.abs(head.position.y - 0.5) < 1e-6, `y=${head.position.y}`)
  graph.applyTimeToRoot(root, null, doc, 2)
  assert.ok(Math.abs(head.position.y - 1) < 1e-6, `y=${head.position.y}`)
  // loop:false clamps past the end
  graph.applyTimeToRoot(root, null, doc, 99)
  assert.ok(Math.abs(head.position.y - 1) < 1e-6, `clamped y=${head.position.y}`)
})

t('nodeAnimations loop wraps time', () => {
  const doc = schema.createDefaultScene()
  const track = {
    position: {
      keyframes: [
        { time: 0, value: [0, 0, 0] },
        { time: 2, value: [0, 4, 0] },
      ],
    },
    loop: true,
  }
  doc.objects = [{ id: 'char', type: 'gltf', src: 'x.glb', nodeAnimations: { Head: track } }]
  const root = new THREE.Group()
  root.userData.sceneObject = true
  root.userData.id = 'char'
  const head = new THREE.Object3D()
  root.add(head)
  root.userData.nodeAnims = [{ node: head, tracks: track }]
  graph.applyTimeToRoot(root, null, doc, 3) // wraps to t=1 → y=2
  assert.ok(Math.abs(head.position.y - 2) < 1e-6, `wrapped y=${head.position.y}`)
})

t('cameraHasAnimation sees cameraShakes', () => {
  const base = { version: 1, camera: { position: [0, 0, 5], target: [0, 0, 0] }, objects: [] }
  assert.equal(graph.cameraHasAnimation(schema.withSceneDefaults(base)), false)
  const shaken = schema.withSceneDefaults({ ...base, cameraShakes: [{ time: 0, duration: 1 }] })
  assert.equal(graph.cameraHasAnimation(shaken), true)
})

/* ---------------- animationSequence (PART 2.3) ---------------- */

console.log('\nanimationSequence:')

function makeSeqClip(name, duration) {
  const track = new THREE.VectorKeyframeTrack(
    'node.position',
    [0, duration / 2, duration],
    [0, 0, 0, 4, 0, 0, 8, 0, 0],
  )
  return new THREE.AnimationClip(name, duration, [track])
}

t('sequence player plays a segment at the right local time', () => {
  const root = new THREE.Group()
  const node = new THREE.Object3D()
  node.name = 'node'
  root.add(node)
  const clip = makeSeqClip('walk', 2)
  const player = character.createSequencePlayer(
    root,
    [{ clip: 'walk', start: 1, end: 3, loop: true }],
    [clip],
  )
  player.seek(1) // local 0
  assert.ok(Math.abs(node.position.x) < 1e-6, `x=${node.position.x}`)
  player.seek(2) // local 1 → halfway = 4
  assert.ok(Math.abs(node.position.x - 4) < 1e-6, `x=${node.position.x}`)
})

t('sequence player is deterministic regardless of seek history', () => {
  const build = () => {
    const root = new THREE.Group()
    const node = new THREE.Object3D()
    node.name = 'node'
    root.add(node)
    return { root, node, player: character.createSequencePlayer(root, [{ clip: 'walk', start: 0, end: 4, loop: true }], [makeSeqClip('walk', 2)]) }
  }
  const a = build()
  a.player.seek(0.5)
  a.player.seek(1.5)
  const b = build()
  b.player.seek(1.5)
  assert.ok(Math.abs(a.node.position.x - b.node.position.x) < 1e-9, `${a.node.position.x} vs ${b.node.position.x}`)
})

t('sequence speed scales local time', () => {
  const root = new THREE.Group()
  const node = new THREE.Object3D()
  node.name = 'node'
  root.add(node)
  const player = character.createSequencePlayer(
    root,
    [{ clip: 'walk', start: 0, end: 4, speed: 2, loop: true }],
    [makeSeqClip('walk', 2)],
  )
  player.seek(0.5) // local = 1.0 → x=4
  assert.ok(Math.abs(node.position.x - 4) < 1e-6, `x=${node.position.x}`)
})

t('sequence loop:false clamps at the clip end', () => {
  const root = new THREE.Group()
  const node = new THREE.Object3D()
  node.name = 'node'
  root.add(node)
  const player = character.createSequencePlayer(
    root,
    [{ clip: 'walk', start: 0, end: 4, loop: false }],
    [makeSeqClip('walk', 2)],
  )
  player.seek(3) // local 3 > clip 2 → clamp to 2 → x=8
  assert.ok(Math.abs(node.position.x - 8) < 1e-6, `x=${node.position.x}`)
})

t('sequence disables segments outside their window', () => {
  const root = new THREE.Group()
  const node = new THREE.Object3D()
  node.name = 'node'
  root.add(node)
  const player = character.createSequencePlayer(
    root,
    [{ clip: 'walk', start: 2, end: 4, loop: true }],
    [makeSeqClip('walk', 2)],
  )
  player.seek(1) // outside window
  assert.ok(Math.abs(node.position.x) < 1e-6, `x=${node.position.x}`)
})

t('sequence warns and skips unknown clips', () => {
  const root = new THREE.Group()
  const player = character.createSequencePlayer(root, [{ clip: 'nope', start: 0, end: 1 }], [])
  player.seek(0.5) // no crash
  assert.ok(true)
})

/* ---------------- composeClip (PART 2.3) ---------------- */

console.log('\ncomposeClip:')

function makeHumanSkeleton() {
  const bones = {}
  const add = (name, parent) => {
    const b = new THREE.Bone()
    b.name = name
    bones[name] = b
    if (parent) parent.add(b)
    return b
  }
  const root = add('root', null)
  const pelvis = add('pelvis', root)
  const spine = add('spine', pelvis)
  add('head', spine)
  add('clavicle_l', spine)
  const upperL = add('upperarm_l', bones.clavicle_l)
  add('lowerarm_l', upperL)
  add('clavicle_r', spine)
  const upperR = add('upperarm_r', bones.clavicle_r)
  add('lowerarm_r', upperR)
  add('thigh_l', pelvis)
  add('calf_l', bones.thigh_l)
  add('thigh_r', pelvis)
  add('calf_r', bones.thigh_r)
  const list = []
  root.traverse((o) => list.push(o))
  return { bones, skeleton: new THREE.Skeleton(list) }
}

t('upper_body_bone_names collects the split-bone subtree', () => {
  const { skeleton } = makeHumanSkeleton()
  const set = composer.ComposerClipBuilder.upper_body_bone_names(skeleton, 'spine')
  assert.ok(set.has('spine'))
  assert.ok(set.has('head'))
  assert.ok(set.has('upperarm_l'))
  assert.ok(!set.has('pelvis'))
  assert.ok(!set.has('thigh_l'))
})

t('compose_clip mixes lower-body tracks from lower and upper-body from upper', () => {
  const { skeleton } = makeHumanSkeleton()
  const lower = new THREE.AnimationClip('walk', 2, [
    new THREE.VectorKeyframeTrack('pelvis.position', [0, 2], [0, 0, 0, 0, 1, 0]),
    new THREE.QuaternionKeyframeTrack('thigh_l.quaternion', [0, 2], [0, 0, 0, 1, 0, 0, 0, 1]),
  ])
  const upper = new THREE.AnimationClip('talk', 3, [
    new THREE.QuaternionKeyframeTrack('upperarm_l.quaternion', [0, 3], [0, 0, 0, 1, 0, 0, 0, 1]),
    new THREE.QuaternionKeyframeTrack('spine.quaternion', [0, 3], [0, 0, 0, 1, 0, 0, 0, 1]),
  ])
  const upperNames = composer.ComposerClipBuilder.upper_body_bone_names(skeleton, 'spine')
  const composed = composer.ComposerClipBuilder.compose_clip({
    upper_clip: upper,
    lower_clip: lower,
    upper_body_bone_names: upperNames,
    fps: 30,
    name: 'walk+talk',
  })
  assert.equal(composed.name, 'walk+talk')
  assert.ok(Math.abs(composed.duration - 3) < 1e-9, `duration=${composed.duration}`)
  const names = composed.tracks.map((tr) => tr.name)
  assert.ok(names.includes('pelvis.position'), 'lower keeps pelvis')
  assert.ok(names.includes('thigh_l.quaternion'), 'lower keeps thighs')
  assert.ok(names.includes('upperarm_l.quaternion'), 'upper keeps arms')
  assert.ok(names.includes('spine.quaternion'), 'upper keeps spine')
  assert.equal(names.length, 4, names.join(','))
})

/* ---------------- bone-automap (PART 2.3) ---------------- */

console.log('\nbone-automap:')

const M2M_BONES = [
  'root', 'pelvis', 'spine_01', 'spine_02', 'spine_03',
  'clavicle_l', 'upperarm_l', 'lowerarm_l', 'hand_l',
  'clavicle_r', 'upperarm_r', 'lowerarm_r', 'hand_r',
  'neck_01', 'head',
  'thigh_l', 'calf_l', 'foot_l', 'thigh_r', 'calf_r', 'foot_r',
]

function mkBones(names) {
  return names.map((n) => {
    const b = new THREE.Bone()
    b.name = n
    return b
  })
}

t('detect_mapping_type recognizes identical Mesh2Motion rigs', () => {
  const type = automap.BoneAutoMapper.detect_mapping_type(M2M_BONES, M2M_BONES)
  assert.equal(type, 'mesh2motion')
})

t('detect_mapping_type recognizes Mixamo rigs', () => {
  const mixamo = [
    'mixamorigHips', 'mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2',
    'mixamorigNeck', 'mixamorigHead',
    'mixamorigLeftShoulder', 'mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand',
    'mixamorigRightShoulder', 'mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand',
    'mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot',
    'mixamorigRightUpLeg', 'mixamorigRightLeg', 'mixamorigRightFoot',
  ]
  const type = automap.BoneAutoMapper.detect_mapping_type(M2M_BONES, mixamo)
  assert.equal(type, 'mixamo')
})

t('map_bones maps Mixamo Hips onto pelvis', () => {
  const mixamoNames = [
    'mixamorigHips', 'mixamorigSpine', 'mixamorigSpine1', 'mixamorigSpine2',
    'mixamorigNeck', 'mixamorigHead',
    'mixamorigLeftShoulder', 'mixamorigLeftArm', 'mixamorigLeftForeArm', 'mixamorigLeftHand',
    'mixamorigRightShoulder', 'mixamorigRightArm', 'mixamorigRightForeArm', 'mixamorigRightHand',
    'mixamorigLeftUpLeg', 'mixamorigLeftLeg', 'mixamorigLeftFoot',
    'mixamorigRightUpLeg', 'mixamorigRightLeg', 'mixamorigRightFoot',
  ]
  const mapping = automap.BoneAutoMapper.map_bones(
    mkBones(M2M_BONES),
    mkBones(mixamoNames),
    'mixamo',
  )
  assert.equal(mapping.get('mixamorigHips'), 'pelvis', JSON.stringify([...mapping]))
  assert.ok(mapping.size >= 15, `mapped ${mapping.size}`)
})

t('map_bones canonical slots map a custom humanoid rig', () => {
  const custom = ['Hips', 'Spine', 'Spine1', 'LeftArm', 'LeftForeArm', 'RightArm', 'RightForeArm', 'LeftUpLeg', 'LeftLeg', 'RightUpLeg', 'RightLeg', 'Head']
  const mapping = automap.BoneAutoMapper.map_bones(mkBones(M2M_BONES), mkBones(custom), 'custom')
  assert.ok(mapping.size > 0, 'expected some mapping')
  assert.equal(mapping.get('Hips'), 'pelvis', JSON.stringify([...mapping]))
})

/* ---------------- overlay anchor (bug 5 / PART 2) ---------------- */

console.log('\noverlay anchor:')

t('anchor overrides xPercent/yPercent', () => {
  const [x, y] = overlays.posOf({ anchor: [0.7, 0.2], xPercent: 0.1, yPercent: 0.9 }, 0.5, 0.5)
  assert.equal(x, 0.7)
  assert.equal(y, 0.2)
})

t('falls back to xPercent/yPercent without anchor', () => {
  const [x, y] = overlays.posOf({ xPercent: 0.1, yPercent: 0.9 }, 0.5, 0.5)
  assert.equal(x, 0.1)
  assert.equal(y, 0.9)
})

t('defaults apply when neither is set', () => {
  const [x, y] = overlays.posOf({}, 0.3, 0.4)
  assert.equal(x, 0.3)
  assert.equal(y, 0.4)
})

/* ---------------- schema: character fields (PART 2.3) ---------------- */

console.log('\nschema character fields:')

t('accepts preset/retargetFrom/animationSequence/composeClip', () => {
  const doc = {
    version: 1,
    camera: { position: [0, 0, 5], target: [0, 0, 0] },
    objects: [
      {
        id: 'hero',
        type: 'gltf',
        preset: 'human',
        retargetFrom: true,
        composeClip: { lower: 'walk', upper: 'idle-talking', splitBone: 'spine' },
        animationSequence: [
          { clip: 'idle-a', start: 0, end: 2 },
          { clip: 'walk', start: 2, end: 5, speed: 1.5, fadeIn: 0.3, loop: true },
        ],
      },
    ],
  }
  const r = schema.validateScene(doc)
  assert.equal(r.ok, true, r.errors.map((e) => `${e.path}: ${e.message}`).join('\n'))
})

t('rejects sequence with end <= start', () => {
  const doc = {
    version: 1,
    camera: { position: [0, 0, 5], target: [0, 0, 0] },
    objects: [{ id: 'a', type: 'gltf', src: 'x.glb', animationSequence: [{ clip: 'walk', start: 2, end: 2 }] }],
  }
  const r = schema.validateScene(doc)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => /end must be greater than start/.test(e.message)), JSON.stringify(r.errors))
})

t('rejects composeClip missing clip names', () => {
  const doc = {
    version: 1,
    camera: { position: [0, 0, 5], target: [0, 0, 0] },
    objects: [{ id: 'a', type: 'gltf', src: 'x.glb', composeClip: { lower: '', upper: 'idle' } }],
  }
  const r = schema.validateScene(doc)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => /composeClip/.test(e.message)), JSON.stringify(r.errors))
})

t('rejects bad sequence speed', () => {
  const doc = {
    version: 1,
    camera: { position: [0, 0, 5], target: [0, 0, 0] },
    objects: [{ id: 'a', type: 'gltf', src: 'x.glb', animationSequence: [{ clip: 'walk', start: 0, end: 1, speed: 0 }] }],
  }
  const r = schema.validateScene(doc)
  assert.equal(r.ok, false)
  assert.ok(r.errors.some((e) => /speed/.test(e.message)), JSON.stringify(r.errors))
})

/* ---------------- karaoke captions: alignment + bounds guards ---------------- */

console.log('\ncaptions:')

function mockCtx(calls) {
  const store = {}
  return new Proxy(store, {
    get(t, k) {
      if (k === 'measureText') return (txt) => ({ width: String(txt).length * 8 })
      if (k === 'fillText' || k === 'strokeText') {
        return (txt, x, y) => { calls.push({ fn: k, txt: String(txt), x, y }) }
      }
      if (k === 'translate') return (x, y) => { calls.push({ fn: 'translate', x, y }) }
      if (k in t) return t[k]
      return () => {}
    },
    set(t, k, v) { t[k] = v; return true },
  })
}

function captionDoc(words) {
  const doc = schema.createDefaultScene()
  doc.settings.duration = 10
  doc.captions = { words, style: { fontSize: 40, yPercent: 80 } }
  return doc
}

const camera = new THREE.PerspectiveCamera()

t('captions draw without throwing on words missing start/end', () => {
  const calls = []
  const doc = captionDoc([
    { text: 'hello', start: 0, end: 1 },
    { text: 'broken' }, // no start/end — hand-written scene.json
    { text: 'world', start: 2, end: 3 },
  ])
  const ctx = mockCtx(calls)
  overlays.drawHud(ctx, doc, 0.5, camera, 640, 360, new Map())
  overlays.drawHud(ctx, doc, 2.5, camera, 640, 360, new Map())
  overlays.drawHud(ctx, doc, 9.9, camera, 640, 360, new Map())
  assert.ok(true)
})

t('captions draw without throwing on NaN timestamps', () => {
  const calls = []
  const doc = captionDoc([
    { text: 'ok', start: 0, end: 1 },
    { text: 'nan', start: NaN, end: NaN },
    { text: 'fine', start: 1.5, end: 2.5 },
  ])
  overlays.drawHud(mockCtx(calls), doc, 0.5, camera, 640, 360, new Map())
  overlays.drawHud(mockCtx(calls), doc, 2.0, camera, 640, 360, new Map())
  assert.ok(true)
})

t('captions draw without throwing on sparse word arrays', () => {
  const words = [{ text: 'one', start: 0, end: 1 }]
  words[2] = { text: 'three', start: 2, end: 3 } // hole at index 1
  overlays.drawHud(mockCtx([]), captionDoc(words), 0.5, camera, 640, 360, new Map())
  overlays.drawHud(mockCtx([]), captionDoc(words), 2.5, camera, 640, 360, new Map())
  assert.ok(true)
})

t('captions: non-active words sit on evenly spaced slots (alignment regression)', () => {
  const calls = []
  const words = [
    { text: 'aaaa', start: 0, end: 2 }, // 32px wide (measureText = len*8)
    { text: 'bb', start: 2, end: 4 },   // active at t=2.5
    { text: 'cc', start: 4, end: 6 },
  ]
  overlays.drawHud(mockCtx(calls), captionDoc(words), 2.5, camera, 640, 360, new Map())

  // the active word also strokes, but in translated local coords (y = 0);
  // non-active words stroke at the caption baseline (y = 80% of height)
  const captionY = 0.8 * 360
  const strokes = calls.filter((c) => c.fn === 'strokeText' && c.y === captionY)
  const translates = calls.filter((c) => c.fn === 'translate')
  assert.equal(strokes.length, 2, `expected 2 non-active strokes, got ${strokes.length}`)
  assert.equal(translates.length, 1, 'active word uses one translate')

  // absolute left edges of non-active words (word0 first, then word2)
  const left0 = strokes[0].x
  const left2 = strokes[1].x
  const w0 = strokes[0].txt.length * 8
  const w1 = words[1].text.length * 8
  // left2 = left0 + w0 + space + w1 + space → two gaps
  const space = (left2 - left0 - w0 - w1) / 2
  // active word center = translate x; must equal left0 + w0 + space + w1/2
  const expectedCx1 = left0 + w0 + space + w1 / 2
  assert.ok(
    Math.abs(translates[0].x - expectedCx1) < 0.5,
    `active center ${translates[0].x} != expected ${expectedCx1} (uneven slots)`,
  )
  // space must be positive and uniform
  assert.ok(space > 0, `space=${space}`)
})

/* ---------------- templates (real files) ---------------- */

console.log('\ntemplates:')

const templateDir = path.join(ROOT, 'public', 'templates')
for (const file of fs.existsSync(templateDir) ? fs.readdirSync(templateDir) : []) {
  if (!file.endsWith('.json')) continue
  t(`${file} validates`, () => {
    const scene = JSON.parse(fs.readFileSync(path.join(templateDir, file), 'utf8'))
    const r = validateScene(scene)
    assert.equal(r.ok, true, r.errors.map((e) => `${e.path}: ${e.message}`).join('\n'))
  })
}

/* ---------------- report ---------------- */

console.log(`\n${passed} passed, ${failed} failed`)
fs.rmSync(OUT, { recursive: true, force: true })
process.exit(failed > 0 ? 1 : 0)
