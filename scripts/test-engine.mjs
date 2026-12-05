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

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = fs.mkdtempSync(path.join(os.tmpdir(), 'sbl-test-'))

await esbuild.build({
  // named entryPoints → flat output (array form nests under the common base dir)
  entryPoints: { animation: 'src/engine/animation.ts', sceneSchema: 'src/schema/sceneSchema.ts' },
  bundle: true,
  format: 'esm',
  platform: 'node',
  outdir: OUT,
  outExtension: { '.js': '.mjs' }, // Node 18+: force ESM regardless of package type
  logLevel: 'silent',
})

const animation = await import('file://' + path.join(OUT, 'animation.mjs'))
const schema = await import('file://' + path.join(OUT, 'sceneSchema.mjs'))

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
