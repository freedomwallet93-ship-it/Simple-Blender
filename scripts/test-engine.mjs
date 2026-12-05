#!/usr/bin/env node
/**
 * test-engine.mjs — unit tests for the pure engine modules
 * (animation sampling + scene schema validation).
 *
 * The TS sources are bundled with esbuild (already present as a vite
 * dependency) so plain Node can run them:  npm test
 */

import { build } from 'esbuild'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import assert from 'node:assert/strict'

const __dirname = dirname(fileURLToPath(import.meta.url))
const root = join(__dirname, '..')
const outDir = mkdtempSync(join(tmpdir(), 'studio-test-'))

let passed = 0
let failed = 0
function test(name, fn) {
  try {
    fn()
    passed++
    console.log(`  ✓ ${name}`)
  } catch (e) {
    failed++
    console.error(`  ✗ ${name}\n    ${e.message}`)
  }
}

try {
  await build({
    entryPoints: {
      animation: join(root, 'src/engine/animation.ts'),
      sceneSchema: join(root, 'src/schema/sceneSchema.ts'),
    },
    bundle: true,
    format: 'esm',
    platform: 'node',
    outdir: outDir,
    logLevel: 'silent',
  })

  const anim = await import(pathToFileURL(join(outDir, 'animation.js')).href)
  const schema = await import(pathToFileURL(join(outDir, 'sceneSchema.js')).href)

  const { sampleTrack, sampleVec3, lerpScalar, upsertKeyframe, removeKeyframeAt, findKeyframeIndex } = anim
  const { validateScene, parseScene, createDefaultScene, SCENE_VERSION } = schema

  /* ---------------- animation ---------------- */
  console.log('\nanimation:')

  test('empty track samples to undefined', () => {
    assert.equal(sampleTrack([], 1), undefined)
    assert.equal(sampleTrack(undefined, 1), undefined)
  })

  test('clamps before first / after last keyframe', () => {
    const track = [
      { time: 1, value: 10 },
      { time: 3, value: 30 },
    ]
    assert.equal(sampleTrack(track, 0), 10)
    assert.equal(sampleTrack(track, 99), 30)
  })

  test('linear interpolation at midpoint', () => {
    const track = [
      { time: 0, value: 0 },
      { time: 2, value: 100 },
    ]
    assert.equal(sampleTrack(track, 1), 50)
    assert.equal(sampleTrack(track, 0.5), 25)
  })

  test('step easing holds the left value', () => {
    const track = [
      { time: 0, value: 0, easing: 'step' },
      { time: 2, value: 100 },
    ]
    assert.equal(sampleTrack(track, 1.99), 0)
    assert.equal(sampleTrack(track, 2), 100)
  })

  test('bezier easing differs from linear mid-segment', () => {
    const linear = lerpScalar(0, 10, 0.25, 'linear')
    const bezier = lerpScalar(0, 10, 0.25, 'bezier')
    assert.equal(linear, 2.5)
    assert.ok(Math.abs(bezier - 1.5625) < 1e-9, `expected 1.5625, got ${bezier}`)
  })

  test('vec3 tracks interpolate component-wise', () => {
    const track = [
      { time: 0, value: [0, 10, -10] },
      { time: 1, value: [10, 20, 0] },
    ]
    assert.deepEqual(sampleVec3(track, 0.5), [5, 15, -5])
  })

  test('upsert replaces same-time keyframes and sorts', () => {
    let track = upsertKeyframe(undefined, 2, 5)
    track = upsertKeyframe(track, 0, 1)
    track = upsertKeyframe(track, 2, 9)
    assert.equal(track.length, 2)
    assert.equal(track[0].time, 0)
    assert.equal(track[1].value, 9)
    assert.equal(findKeyframeIndex(track, 2), 1)
  })

  test('removeKeyframeAt removes within epsilon', () => {
    const track = [
      { time: 0, value: 0 },
      { time: 1, value: 5 },
    ]
    const next = removeKeyframeAt(track, 1)
    assert.equal(next.length, 1)
  })

  /* ---------------- schema ---------------- */
  console.log('\nschema:')

  const validScene = createDefaultScene()

  test('createDefaultScene passes validation', () => {
    const r = validateScene(validScene)
    assert.equal(r.ok, true, JSON.stringify(r.errors))
    assert.equal(r.scene.version, SCENE_VERSION)
  })

  test('rejects non-objects', () => {
    assert.equal(validateScene(null).ok, false)
    assert.equal(validateScene('hi').ok, false)
    assert.equal(validateScene([1]).ok, false)
  })

  test('requires version, camera and objects', () => {
    const r = validateScene({})
    assert.equal(r.ok, false)
    const paths = r.errors.map((e) => e.path)
    assert.ok(paths.includes('version'))
    assert.ok(paths.includes('camera'))
    assert.ok(paths.includes('objects'))
  })

  test('rejects duplicate object ids', () => {
    const doc = {
      version: 1,
      camera: { position: [0, 0, 5], target: [0, 0, 0] },
      objects: [
        { id: 'a', type: 'box' },
        { id: 'a', type: 'sphere' },
      ],
    }
    const r = validateScene(doc)
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.message.includes('duplicate')))
  })

  test('rejects bad transforms and unknown types', () => {
    const doc = {
      version: 1,
      camera: { position: [0, 0, 5], target: [0, 0, 0] },
      objects: [{ id: 'a', type: 'blob', position: [1, 2] }],
    }
    const r = validateScene(doc)
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.path === 'objects[0].type'))
    assert.ok(r.errors.some((e) => e.path === 'objects[0].position'))
  })

  test('gltf requires src; parent must exist', () => {
    const doc = {
      version: 1,
      camera: { position: [0, 0, 5], target: [0, 0, 0] },
      objects: [
        { id: 'm', type: 'gltf' },
        { id: 'c', type: 'box', parent: 'nope' },
      ],
    }
    const r = validateScene(doc)
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.path === 'objects[0].src'))
    assert.ok(r.errors.some((e) => e.path === 'objects[1].parent'))
  })

  test('keyframe tracks validate value shapes and easing', () => {
    const doc = {
      version: 1,
      camera: { position: [0, 0, 5], target: [0, 0, 0] },
      objects: [
        {
          id: 'a',
          type: 'box',
          animation: {
            position: [{ time: 0, value: [1, 2, 3] }],
            opacity: [{ time: 0, value: 'x', easing: 'elastic' }],
          },
        },
      ],
    }
    const r = validateScene(doc)
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.path === 'objects[0].animation.opacity[0].value'))
    assert.ok(r.errors.some((e) => e.path === 'objects[0].animation.opacity[0].easing'))
  })

  test('parseScene reports invalid JSON with path (root)', () => {
    const r = parseScene('{oops')
    assert.equal(r.ok, false)
    assert.equal(r.errors[0].path, '')
  })

  test('cameraCuts and lights validate', () => {
    const doc = {
      version: 1,
      camera: { position: [0, 0, 5], target: [0, 0, 0] },
      cameraCuts: [{ time: 'x', position: [1, 2, 3], target: [0, 0, 0] }],
      lights: [{ type: 'laser' }],
      objects: [],
    }
    const r = validateScene(doc)
    assert.equal(r.ok, false)
    assert.ok(r.errors.some((e) => e.path === 'cameraCuts[0].time'))
    assert.ok(r.errors.some((e) => e.path === 'lights[0].type'))
  })

  /* ---------------- templates ---------------- */
  console.log('\ntemplates:')

  for (const file of ['orbital-cubes.json', 'neon-showcase.json']) {
    test(`${file} validates`, () => {
      const doc = JSON.parse(readFileSync(join(root, 'public/templates', file), 'utf8'))
      const r = validateScene(doc)
      assert.equal(r.ok, true, JSON.stringify(r.errors, null, 2))
    })
  }
} finally {
  rmSync(outDir, { recursive: true, force: true })
}

console.log(`\n${passed} passed, ${failed} failed`)
process.exit(failed === 0 ? 0 : 1)
