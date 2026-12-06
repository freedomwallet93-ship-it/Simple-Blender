#!/usr/bin/env node
/**
 * autorig-glb — bind a skeleton to an unskinned mesh and compute skin weights,
 * wrapping the ported Mesh2Motion solvers (pure Node, no browser, no install).
 *
 * Usage:
 *   node scripts/autorig-glb.mjs <input.glb> [-o out.glb] [--skeleton donor.glb] [--smooth]
 *
 * - `--skeleton` donor GLB must contain a skin; defaults to the bundled human
 *   preset (public/assets/human/model.glb).
 * - Weights come from WeightCalculator (closest bone by midpoint distance with
 *   pelvis special-casing), optionally smoothed across boundaries (--smooth).
 * - If the input already has a skin, its own joints are reused (refit).
 *
 * Output: <input>.rigged.glb (or -o path). Exit code 0 on success.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import esbuild from 'esbuild'
import * as THREE from 'three'
import {
  readGlb, writeGlb, nodeLocalMatrix, computeWorldMatrices, mul4, invert4,
  readAccessor, appendAccessor,
} from './lib/glb.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))

// Bundle the ported TS solvers on the fly (same pattern as test-engine.mjs —
// Node 18+ cannot import TypeScript directly).
const bundleDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sbl-autorig-'))
await esbuild.build({
  entryPoints: { solvers: path.join(here, 'autorig-entry.ts') },
  bundle: true,
  format: 'esm',
  platform: 'node',
  // bundle three too — the temp dir lives outside the repo, so bare specifiers
  // like 'three' would not resolve from there
  outfile: path.join(bundleDir, 'solvers.mjs'),
  logLevel: 'silent',
})
const { WeightCalculator, WeightSmoother, SkeletonType } = await import(
  'file://' + path.join(bundleDir, 'solvers.mjs')
)

// ---------- args ----------
const args = process.argv.slice(2)
let input = null
let out = null
let skeletonPath = null
let smooth = false
for (let i = 0; i < args.length; i++) {
  const a = args[i]
  if (a === '-o' || a === '--out') out = args[++i]
  else if (a === '--skeleton') skeletonPath = args[++i]
  else if (a === '--smooth') smooth = true
  else if (a === '-h' || a === '--help') {
    console.log('usage: node scripts/autorig-glb.mjs <input.glb> [-o out.glb] [--skeleton donor.glb] [--smooth]')
    process.exit(0)
  } else if (!a.startsWith('-') && !input) input = a
  else {
    console.error(`unknown argument: ${a}`)
    process.exit(2)
  }
}
if (!input) {
  console.error('usage: node scripts/autorig-glb.mjs <input.glb> [-o out.glb] [--skeleton donor.glb] [--smooth]')
  process.exit(2)
}
if (!fs.existsSync(input)) {
  console.error(`autorig: input not found: ${input}`)
  process.exit(1)
}
if (!skeletonPath) {
  skeletonPath = path.join(here, '..', 'public', 'assets', 'human', 'model.glb')
  if (!fs.existsSync(skeletonPath)) {
    console.error(`autorig: default skeleton missing (${skeletonPath}) — pass --skeleton`)
    process.exit(1)
  }
}

// ---------- load ----------
const target = readGlb(input)
const donor = readGlb(skeletonPath)
const tj = target.json
const dj = donor.json

if (!dj.skins?.length) {
  console.error(`autorig: skeleton donor has no skin: ${skeletonPath}`)
  process.exit(1)
}
tj.nodes ??= []
tj.meshes ??= []
tj.skins ??= []
tj.accessors ??= []
tj.bufferViews ??= []
tj.scenes ??= [{ nodes: [] }]
if (tj.scene === undefined) tj.scene = 0
tj.scenes[tj.scene].nodes ??= []

const binChunks = [target.bin ?? Buffer.alloc(0)]
const donorWorld = computeWorldMatrices(dj).worlds

// ---------- resolve joint hierarchy (reuse input skin if present) ----------
let jointDonorIndices // donor node indices for each joint (donor path)
let existingInputSkin = tj.skins.length > 0 ? tj.skins[0] : null

// collect donor joints + ancestors needed to keep hierarchy intact
const donorJoints = dj.skins[0].joints
const needed = new Set(donorJoints)
{
  const parents = computeWorldMatrices(dj).parents
  for (const j of donorJoints) {
    let p = parents[j]
    while (p !== undefined && p >= 0) {
      needed.add(p)
      p = parents[p]
    }
  }
}

// clone needed donor nodes into target, remapping children
const nodeMap = new Map() // donor index -> target index
function cloneNode(dIdx) {
  if (nodeMap.has(dIdx)) return nodeMap.get(dIdx)
  const dn = dj.nodes[dIdx]
  const copy = { name: dn.name ?? `bone_${dIdx}` }
  if (dn.matrix) copy.matrix = dn.matrix.slice()
  else {
    if (dn.translation) copy.translation = [...dn.translation]
    if (dn.rotation) copy.rotation = [...dn.rotation]
    if (dn.scale) copy.scale = [...dn.scale]
  }
  const newIdx = tj.nodes.length
  tj.nodes.push(copy)
  nodeMap.set(dIdx, newIdx)
  // children: only those in the needed set
  const children = (dn.children ?? []).filter((c) => needed.has(c)).map((c) => cloneNode(c))
  if (children.length) copy.children = children
  return newIdx
}

const skeletonRootDonor = (() => {
  // topmost needed node(s): needed nodes whose parent isn't needed
  const parents = computeWorldMatrices(dj).parents
  const tops = [...needed].filter((n) => parents[n] === undefined || parents[n] < 0 || !needed.has(parents[n]))
  return tops[0]
})()

let bones // THREE.Bone[] in skin.joints order
let targetJointIndices // target node indices in skin.joints order
let armatureTargetIndex

if (existingInputSkin && existingInputSkin.joints?.length) {
  // refit: reuse input's own skeleton (no node grafting)
  targetJointIndices = existingInputSkin.joints
  bones = buildBonesFromTarget(tj, targetJointIndices)
  armatureTargetIndex = -1
  console.log(`autorig: input already skinned — refitting weights onto ${bones.length} existing joints`)
} else {
  armatureTargetIndex = cloneNode(skeletonRootDonor)
  // graft under scene root
  tj.scenes[tj.scene].nodes.push(armatureTargetIndex)
  // skin.joints order = donor skin.joints order; bones built from TARGET clones
  targetJointIndices = donorJoints.map((d) => nodeMap.get(d))
  bones = buildBonesFromTarget(tj, targetJointIndices)
  console.log(`autorig: grafted skeleton "${path.basename(skeletonPath)}" (${bones.length} joints) onto ${path.basename(input)}`)
}

// ---------- donor frame (for proportion normalization) ----------
// Nearest-bone assignment assumes mesh and skeleton share proportions; map the
// input's world bbox onto the donor skeleton's joint bbox before measuring.
// (Weights only encode vertex→joint association, so measuring in a normalized
// space is safe — inverseBindMatrices handle the real transforms.)
let donorFrame = null
if (!existingInputSkin) {
  const jws = targetJointIndices.map((ni) => computeWorldMatrices(tj).worlds[ni])
  // joint worlds live in the donor's space via graft — recompute from donor:
  const dws = donorJoints.map((d) => donorWorld[d])
  const min = [Infinity, Infinity, Infinity]
  const max = [-Infinity, -Infinity, -Infinity]
  for (const w of dws) {
    const p = transform4(w, 0, 0, 0)
    for (let k = 0; k < 3; k++) {
      min[k] = Math.min(min[k], p[k])
      max[k] = Math.max(max[k], p[k])
    }
  }
  donorFrame = { min, max }
}

// ---------- compute weights per mesh primitive ----------
const skeletonType = SkeletonType.Human
let skinnedMeshes = 0
let smoothed = 0

for (let mi = 0; mi < tj.meshes.length; mi++) {
  const mesh = tj.meshes[mi]
  // find a node using this mesh for its world matrix
  const nodeIdx = tj.nodes.findIndex((n) => n.mesh === mi)
  const world = nodeIdx >= 0 ? computeWorldMatrices(tj).worlds[nodeIdx] : identity()

  for (const prim of mesh.primitives ?? []) {
    const posAcc = prim.attributes?.POSITION
    if (posAcc === undefined) continue
    if (prim.attributes.JOINTS_0 !== undefined && prim.attributes.WEIGHTS_0 !== undefined && !existingInputSkin) {
      continue // already skinned and not refitting
    }

    const positions = readAccessor(tj, target.bin, posAcc)
    const vertCount = positions.length / 3

    // world-space vertices (WeightCalculator compares against world-space bones)
    const geom = new THREE.BufferGeometry()
    const wp = new Float32Array(positions.length)
    for (let v = 0; v < vertCount; v++) {
      const p = transform4(world, positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2])
      wp[v * 3] = p[0]; wp[v * 3 + 1] = p[1]; wp[v * 3 + 2] = p[2]
    }

    // proportion normalization (skinned refit keeps the original space)
    if (donorFrame) {
      let bmin = [Infinity, Infinity, Infinity]
      let bmax = [-Infinity, -Infinity, -Infinity]
      for (let v = 0; v < vertCount; v++) {
        for (let k = 0; k < 3; k++) {
          bmin[k] = Math.min(bmin[k], wp[v * 3 + k])
          bmax[k] = Math.max(bmax[k], wp[v * 3 + k])
        }
      }
      const inH = bmax[1] - bmin[1]
      const donH = donorFrame.max[1] - donorFrame.min[1]
      if (inH > 1e-9 && donH > 1e-9) {
        const scale = donH / inH
        const off = [
          (donorFrame.min[0] + donorFrame.max[0]) / 2 - ((bmin[0] + bmax[0]) / 2) * scale,
          donorFrame.min[1] - bmin[1] * scale,
          (donorFrame.min[2] + donorFrame.max[2]) / 2 - ((bmin[2] + bmax[2]) / 2) * scale,
        ]
        for (let v = 0; v < vertCount; v++) {
          for (let k = 0; k < 3; k++) wp[v * 3 + k] = wp[v * 3 + k] * scale + off[k]
        }
      }
    }

    geom.setAttribute('position', new THREE.BufferAttribute(wp, 3))

    // adjacency index (for smoother) when the primitive is indexed
    let hasIndex = false
    if (prim.indices !== undefined) {
      const idx = readAccessor(tj, target.bin, prim.indices)
      geom.setIndex(new THREE.BufferAttribute(idx, 1))
      hasIndex = true
    }

    const skinIndices = []
    const skinWeights = []
    const calc = new WeightCalculator(bones, geom, skeletonType)
    calc.initialize_caches()
    calc.calculate_median_bone_weights(skinIndices, skinWeights)

    if (smooth && hasIndex) {
      const smoother = new WeightSmoother(geom, bones)
      smoother.smooth_bone_weight_boundaries(skinIndices, skinWeights)
      smoothed++
    }

    // pack VEC4 tuples
    const idxArr = new Uint16Array(vertCount * 4)
    const wArr = new Float32Array(vertCount * 4)
    for (let i = 0; i < vertCount * 4; i++) {
      idxArr[i] = skinIndices[i] ?? 0
      wArr[i] = skinWeights[i] ?? 0
    }

    const idxAcc = appendAccessor(tj, binChunks, idxArr, 'VEC4', 5123, 34963 /* ELEMENT_ARRAY_BUFFER */)
    const wAcc = appendAccessor(tj, binChunks, wArr, 'VEC4', 5126, 34962 /* ARRAY_BUFFER */)
    prim.attributes.JOINTS_0 = idxAcc.accessorIndex
    prim.attributes.WEIGHTS_0 = wAcc.accessorIndex
    skinnedMeshes++
  }
}

// ---------- skin + inverseBindMatrices ----------
if (!existingInputSkin) {
  // IBM_i = inverse(jointWorldBind) * meshWorldBind  (identity at bind pose)
  const meshWorld = tj.nodes.findIndex((n) => n.mesh === 0) >= 0
    ? computeWorldMatrices(tj).worlds[tj.nodes.findIndex((n) => n.mesh === 0)]
    : identity()
  const ibm = new Float32Array(targetJointIndices.length * 16)
  for (let i = 0; i < targetJointIndices.length; i++) {
    const jw = computeWorldMatrices(tj).worlds[targetJointIndices[i]]
    const m = mul4(invert4(jw), meshWorld)
    ibm.set(m, i * 16)
  }
  const ibmAcc = appendAccessor(tj, binChunks, ibm, 'MAT4', 5126)
  const skin = {
    inverseBindMatrices: ibmAcc.accessorIndex,
    joints: targetJointIndices,
    skeleton: armatureTargetIndex >= 0 ? armatureTargetIndex : targetJointIndices[0],
  }
  tj.skins.push(skin)
  const skinIndex = tj.skins.length - 1
  // attach skin to every node referencing a skinned mesh
  for (const n of tj.nodes) {
    if (n.mesh !== undefined && (tj.meshes[n.mesh].primitives ?? []).some((p) => p.attributes?.JOINTS_0 !== undefined)) {
      n.skin = skinIndex
    }
  }
}

// ---------- write ----------
if (!out) out = input.replace(/\.glb$/i, '') + '.rigged.glb'
writeGlb(out, tj, binChunks)

const inSize = fs.statSync(input).size
const outSize = fs.statSync(out).size
console.log(`autorig: wrote ${out}  (${humanSize(inSize)} → ${humanSize(outSize)}${smooth ? `, smoothed ${smoothed} prim(s)` : ''})`)
process.exit(0)

// ---------- helpers ----------
function buildBonesFromTarget(json, jointIndices) {
  const { worlds, parents } = computeWorldMatrices(json)
  const jointSet = new Set(jointIndices)
  const boneByIndex = new Map()
  const list = []
  for (const ni of jointIndices) {
    const n = json.nodes[ni]
    const bone = new THREE.Bone()
    bone.name = n.name ?? `bone_${ni}`
    // Top joints (no joint ancestor) bake the full world transform so the bone
    // tree matches the glTF scene even when non-joint nodes sit above them.
    const p = parents[ni]
    const hasJointParent = p !== undefined && p >= 0 && jointSet.has(p)
    const m = hasJointParent ? nodeLocalMatrix(n) : worlds[ni]
    new THREE.Matrix4().fromArray(m).decompose(bone.position, bone.quaternion, bone.scale)
    boneByIndex.set(ni, bone)
  }
  jointIndices.forEach((ni, i) => {
    const p = parents[ni]
    if (p !== undefined && p >= 0 && boneByIndex.has(p)) {
      boneByIndex.get(p).add(boneByIndex.get(ni))
    }
    list[i] = boneByIndex.get(ni)
  })
  // holder groups keep roots at identity so baked worlds stay put
  list.forEach((b) => {
    if (!b.parent) new THREE.Group().add(b)
  })
  list.forEach((b) => b.updateMatrixWorld(true))
  return list
}

function transform4(m, x, y, z) {
  return [
    m[0] * x + m[4] * y + m[8] * z + m[12],
    m[1] * x + m[5] * y + m[9] * z + m[13],
    m[2] * x + m[6] * y + m[10] * z + m[14],
  ]
}

function identity() {
  return [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]
}

function humanSize(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}
