#!/usr/bin/env node
/**
 * inspect-glb — fast, dependency-free GLB inspector (pure Node, no browser).
 *
 * Usage:
 *   node scripts/inspect-glb.mjs model.glb [--json]
 *
 * Reports size, node/mesh/skin/bone counts, animation clips, materials,
 * bounding box and portability warnings (Draco, Meshopt, specGloss).
 * Runtime: JSON chunk parse only — a few milliseconds per file.
 */
import { readGlb } from './lib/glb.mjs'

const args = process.argv.slice(2)
const jsonMode = args.includes('--json')
const files = args.filter((a) => !a.startsWith('--'))

if (files.length === 0) {
  console.error('usage: node scripts/inspect-glb.mjs <file.glb> [--json]')
  process.exit(2)
}

let exitCode = 0
for (const file of files) {
  try {
    const report = inspect(file)
    if (jsonMode) {
      console.log(JSON.stringify(report, null, 2))
    } else {
      printHuman(report)
    }
    if (report.warnings.length) exitCode = 0 // warnings never fail the command
  } catch (err) {
    console.error(`inspect-glb: ${file}: ${err.message}`)
    exitCode = 1
  }
}
process.exit(exitCode)

function inspect(file) {
  const { json, size } = readGlb(file)
  const warnings = []

  // --- extension portability ---
  const used = json.extensionsUsed ?? []
  const required = json.extensionsRequired ?? []
  if (used.includes('KHR_materials_pbrSpecularGlossiness')) {
    warnings.push('KHR_materials_pbrSpecularGlossiness (specGloss) — converted at load time; not supported natively by all viewers')
  }
  if (used.includes('KHR_draco_mesh_compression')) {
    warnings.push('KHR_draco_mesh_compression — needs a Draco decoder (this app ships one in public/draco/)')
  }
  if (used.includes('EXT_meshopt_compression')) {
    warnings.push('EXT_meshopt_compression — needs EXT_meshopt_decoder (this app enables MeshoptDecoder)')
  }
  for (const ext of required) {
    if (!['KHR_draco_mesh_compression', 'EXT_meshopt_compression'].includes(ext)) {
      warnings.push(`required extension ${ext} may not be supported by every viewer`)
    }
  }

  // --- structure ---
  const nodes = json.nodes ?? []
  const meshes = json.meshes ?? []
  const skins = json.skins ?? []
  const materials = json.materials ?? []
  const animations = json.animations ?? []
  const cameras = json.cameras ?? []
  const images = json.images ?? []
  const textures = json.textures ?? []
  const accessors = json.accessors ?? []

  let boneCount = 0
  if (skins.length) {
    boneCount = skins.reduce((n, s) => n + (s.joints?.length ?? 0), 0)
  }

  // primitive attributes across all meshes
  let primitiveCount = 0
  const attrKeys = new Set()
  let triangleCount = 0
  for (const mesh of meshes) {
    for (const prim of mesh.primitives ?? []) {
      primitiveCount++
      Object.keys(prim.attributes ?? {}).forEach((k) => attrKeys.add(k))
      if (prim.indices !== undefined) {
        triangleCount += (accessors[prim.indices]?.count ?? 0) / 3
      } else if (prim.attributes?.POSITION !== undefined) {
        triangleCount += (accessors[prim.attributes.POSITION]?.count ?? 0) / 3
      }
    }
  }

  // --- bounding box (union of POSITION accessor min/max) ---
  let bbox = null
  for (const acc of accessors) {
    if (acc.type !== 'VEC3' || !acc.min || !acc.max) continue
    // only POSITION-like accessors have min/max per gltf spec — include all VEC3 with min/max
    if (!bbox) bbox = { min: [...acc.min], max: [...acc.max] }
    else {
      for (let i = 0; i < 3; i++) {
        bbox.min[i] = Math.min(bbox.min[i], acc.min[i])
        bbox.max[i] = Math.max(bbox.max[i], acc.max[i])
      }
    }
  }

  // --- animations ---
  const clipList = animations.map((a) => {
    const channels = a.channels ?? []
    const targets = channels.map((c) => {
      const t = c.target ?? {}
      const node = t.node !== undefined ? nodes[t.node]?.name ?? `#${t.node}` : '?'
      return `${node}.${t.path}`
    })
    // duration = max input accessor max
    let duration = 0
    for (const s of a.samplers ?? []) {
      const input = accessors[s.input]
      if (input?.max?.[0] !== undefined) duration = Math.max(duration, input.max[0])
    }
    return {
      name: a.name ?? '(unnamed)',
      duration: round(duration),
      channels: channels.length,
      targets: targets.slice(0, 6),
    }
  })

  // --- materials ---
  const materialList = materials.map((m) => {
    const flags = []
    if (m.pbrMetallicRoughness) flags.push('metallicRoughness')
    if (m.extensions?.KHR_materials_pbrSpecularGlossiness) flags.push('specGloss')
    if (m.normalTexture) flags.push('normal')
    if (m.occlusionTexture) flags.push('occlusion')
    if (m.emissiveTexture) flags.push('emissive')
    if (m.alphaMode && m.alphaMode !== 'OPAQUE') flags.push(m.alphaMode.toLowerCase())
    return { name: m.name ?? '(unnamed)', flags }
  })

  // --- warnings: unskinned meshes (autorig candidates) / no animations ---
  if (skins.length === 0 && meshes.length > 0) {
    warnings.push('no skin — mesh is static (run `npm run autorig` to bind a skeleton)')
  }
  if (meshes.length && !attrKeys.has('JOINTS_0') && skins.length > 0) {
    warnings.push('skin present but primitives lack JOINTS_0')
  }

  return {
    file,
    size,
    sizeHuman: humanSize(size),
    version: json.asset?.version ?? '?',
    generator: json.asset?.generator ?? null,
    nodes: nodes.length,
    meshes: meshes.length,
    primitives: primitiveCount,
    triangles: Math.round(triangleCount),
    skins: skins.length,
    bones: boneCount,
    animations: clipList,
    materials: materialList,
    images: images.length,
    textures: textures.length,
    cameras: cameras.length,
    attributes: [...attrKeys].sort(),
    bbox,
    extensionsUsed: used,
    extensionsRequired: required,
    warnings,
  }
}

function printHuman(r) {
  const line = (k, v) => console.log(`  ${k.padEnd(14)} ${v}`)
  console.log(`${r.file}  (${r.sizeHuman}, glTF ${r.version}${r.generator ? `, ${r.generator}` : ''})`)
  line('nodes', `${r.nodes}   meshes: ${r.meshes} (${r.primitives} prims, ~${r.triangles} tris)`)
  line('skins', `${r.skins} skin(s), ${r.bones} bones`)
  line('materials', r.materials.length ? r.materials.map((m) => m.name + (m.flags.length ? `[${m.flags.join(',')}]` : '')).join(', ') : '(none)')
  line('attributes', r.attributes.join(', ') || '(none)')
  if (r.bbox) {
    line('bbox', `min(${r.bbox.min.map((n) => n.toFixed(2)).join(', ')})  max(${r.bbox.max.map((n) => n.toFixed(2)).join(', ')})`)
  }
  if (r.animations.length) {
    console.log(`  animations   ${r.animations.length}`)
    for (const a of r.animations) {
      console.log(`    - ${a.name}  ${a.duration}s  ${a.channels} ch  → ${a.targets.join(', ')}${a.targets.length === 6 ? '…' : ''}`)
    }
  } else {
    line('animations', '(none)')
  }
  if (r.extensionsUsed.length) line('extensions', r.extensionsUsed.join(', '))
  for (const w of r.warnings) console.log(`  ⚠ ${w}`)
}

function round(n) {
  return Math.round(n * 1000) / 1000
}

function humanSize(n) {
  if (n < 1024) return `${n} B`
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`
  return `${(n / (1024 * 1024)).toFixed(2)} MB`
}
