/**
 * Minimal pure-Node GLB reader/writer (no dependencies).
 * GLB = 12-byte header + JSON chunk + optional BIN chunk (each chunk:
 * 4-byte length, 4-byte type, payload padded to 4 bytes).
 */
import fs from 'node:fs'

const MAGIC = 0x46546c67 // 'glTF'
const CHUNK_JSON = 0x4e4f534a // 'JSON'
const CHUNK_BIN = 0x004e4942 // 'BIN\0'

export function readGlb(filePath) {
  const buf = fs.readFileSync(filePath)
  if (buf.length < 20) throw new Error(`${filePath}: too small to be a GLB`)
  const magic = buf.readUInt32LE(0)
  const version = buf.readUInt32LE(4)
  const total = buf.readUInt32LE(8)
  if (magic !== MAGIC) throw new Error(`${filePath}: not a GLB (bad magic)`)
  if (version !== 2) throw new Error(`${filePath}: unsupported GLB version ${version}`)
  if (total > buf.length) throw new Error(`${filePath}: truncated (header says ${total}, have ${buf.length})`)

  let offset = 12
  let json = null
  let bin = null
  while (offset + 8 <= buf.length) {
    const len = buf.readUInt32LE(offset)
    const type = buf.readUInt32LE(offset + 4)
    const start = offset + 8
    if (type === CHUNK_JSON) json = JSON.parse(buf.subarray(start, start + len).toString('utf8'))
    else if (type === CHUNK_BIN) bin = buf.subarray(start, start + len)
    // chunkLength includes its 4-byte padding per the glTF 2.0 spec
    offset = start + len
  }
  if (!json) throw new Error(`${filePath}: missing JSON chunk`)
  return { json, bin, size: buf.length }
}

export function buildGlb(json, bin) {
  const enc = Buffer.from(JSON.stringify(json), 'utf8')
  const jsonPad = (4 - (enc.length % 4)) % 4
  const jsonChunk = Buffer.concat([enc, Buffer.alloc(jsonPad, 0x20)]) // pad JSON with spaces
  let binChunk = null
  if (bin && bin.length) {
    const binPad = (4 - (bin.length % 4)) % 4
    binChunk = Buffer.concat([bin, Buffer.alloc(binPad, 0)])
  }
  const total = 12 + 8 + jsonChunk.length + (binChunk ? 8 + binChunk.length : 0)
  const head = Buffer.alloc(12)
  head.writeUInt32LE(MAGIC, 0)
  head.writeUInt32LE(2, 4)
  head.writeUInt32LE(total, 8)
  const jsonHeader = Buffer.alloc(8)
  jsonHeader.writeUInt32LE(jsonChunk.length, 0)
  jsonHeader.writeUInt32LE(CHUNK_JSON, 4)
  if (!binChunk) return Buffer.concat([head, jsonHeader, jsonChunk])
  const binHeader = Buffer.alloc(8)
  binHeader.writeUInt32LE(binChunk.length, 0)
  binHeader.writeUInt32LE(CHUNK_BIN, 4)
  return Buffer.concat([head, jsonHeader, jsonChunk, binHeader, binChunk])
}

/** Read a typed-array view of an accessor (returns Array-like; handles sparse by throwing). */
export function readAccessor(json, bin, index) {
  const acc = json.accessors[index]
  if (!acc) throw new Error(`accessor ${index} missing`)
  if (acc.bufferView === undefined) return new Float32Array(acc.count * components(acc.type))
  const bv = json.bufferViews[acc.bufferView]
  const comp = componentType(acc.componentType)
  const n = components(acc.type)
  const elemSize = comp.BYTES_PER_ELEMENT * n
  const start = (bv.byteOffset ?? 0) + (acc.byteOffset ?? 0)
  const out = new comp(acc.count * n)
  const src = Buffer.from(bin.buffer, bin.byteOffset + start, acc.count * elemSize)
  // copy via Buffer to respect alignment
  const tmp = Buffer.alloc(acc.count * elemSize)
  src.copy(tmp)
  for (let i = 0; i < out.length; i++) {
    const o = i * comp.BYTES_PER_ELEMENT
    if (comp === Float32Array) out[i] = tmp.readFloatLE(o)
    else if (comp === Uint16Array) out[i] = tmp.readUInt16LE(o)
    else if (comp === Uint8Array) out[i] = tmp.readUInt8(o)
    else if (comp === Int16Array) out[i] = tmp.readInt16LE(o)
    else if (comp === Int8Array) out[i] = tmp.readInt8(o)
    else if (comp === Uint32Array) out[i] = tmp.readUInt32LE(o)
  }
  return out
}

function componentType(ct) {
  switch (ct) {
    case 5120: return Int8Array
    case 5121: return Uint8Array
    case 5122: return Int16Array
    case 5123: return Uint16Array
    case 5125: return Uint32Array
    case 5126: return Float32Array
    default: throw new Error(`unsupported componentType ${ct}`)
  }
}

function components(type) {
  switch (type) {
    case 'SCALAR': return 1
    case 'VEC2': return 2
    case 'VEC3': return 3
    case 'VEC4': return 4
    case 'MAT4': return 16
    default: throw new Error(`unsupported accessor type ${type}`)
  }
}

/** Node local matrix (from matrix or TRS). */
export function nodeLocalMatrix(node) {
  const m = node.matrix
  if (m) return m.slice()
  const t = node.translation ?? [0, 0, 0]
  const r = node.rotation ?? [0, 0, 0, 1]
  const s = node.scale ?? [1, 1, 1]
  return trsToMatrix(t, r, s)
}

function trsToMatrix(t, q, s) {
  const [x, y, z, w] = q
  const x2 = x + x, y2 = y + y, z2 = z + z
  const xx = x * x2, xy = x * y2, xz = x * z2
  const yy = y * y2, yz = y * z2, zz = z * z2
  const wx = w * x2, wy = w * y2, wz = w * z2
  return [
    (1 - (yy + zz)) * s[0], (xy + wz) * s[0], (xz - wy) * s[0], 0,
    (xy - wz) * s[1], (1 - (xx + zz)) * s[1], (yz + wx) * s[1], 0,
    (xz + wy) * s[2], (yz - wx) * s[2], (1 - (xx + yy)) * s[2], 0,
    t[0], t[1], t[2], 1,
  ]
}

/** World matrices for every node (column-major 16). */
export function computeWorldMatrices(json) {
  const count = json.nodes.length
  const parents = new Array(count).fill(-1)
  json.scenes[json.scene ?? 0].nodes.forEach((n) => markParents(json, n, -1, parents))
  for (let i = 0; i < count; i++) {
    // nodes not in the scene still get local-only worlds
    if (parents[i] === -1 && !isSceneRoot(json, i)) parents[i] = -2 // detached marker
  }
  const worlds = new Array(count)
  for (let i = 0; i < count; i++) computeWorld(json, i, parents, worlds, new Set())
  return { worlds, parents }
}

function isSceneRoot(json, idx) {
  return (json.scenes[json.scene ?? 0].nodes ?? []).includes(idx)
}

function markParents(json, node, parent, parents) {
  parents[node] = parent
  for (const c of json.nodes[node].children ?? []) markParents(json, c, node, parents)
}

function computeWorld(json, i, parents, worlds, visiting) {
  if (worlds[i]) return worlds[i]
  if (visiting.has(i)) throw new Error(`node cycle at ${i}`)
  visiting.add(i)
  const local = nodeLocalMatrix(json.nodes[i])
  const p = parents[i]
  if (p === undefined || p < 0) {
    worlds[i] = local
  } else {
    const pw = computeWorld(json, p, parents, worlds, visiting)
    worlds[i] = mul4(pw, local)
  }
  visiting.delete(i)
  return worlds[i]
}

export function mul4(a, b) {
  const out = new Array(16)
  for (let c = 0; c < 4; c++) {
    for (let r = 0; r < 4; r++) {
      out[c * 4 + r] =
        a[r] * b[c * 4] + a[4 + r] * b[c * 4 + 1] + a[8 + r] * b[c * 4 + 2] + a[12 + r] * b[c * 4 + 3]
    }
  }
  return out
}

export function invert4(m) {
  // general 4x4 inverse (column-major)
  const inv = new Array(16)
  const a = m
  inv[0] = a[5] * a[10] * a[15] - a[5] * a[11] * a[14] - a[9] * a[6] * a[15] + a[9] * a[7] * a[14] + a[13] * a[6] * a[11] - a[13] * a[7] * a[10]
  inv[4] = -a[4] * a[10] * a[15] + a[4] * a[11] * a[14] + a[8] * a[6] * a[15] - a[8] * a[7] * a[14] - a[12] * a[6] * a[11] + a[12] * a[7] * a[10]
  inv[8] = a[4] * a[9] * a[15] - a[4] * a[11] * a[13] - a[8] * a[5] * a[15] + a[8] * a[7] * a[13] + a[12] * a[5] * a[11] - a[12] * a[7] * a[9]
  inv[12] = -a[4] * a[9] * a[14] + a[4] * a[10] * a[13] + a[8] * a[5] * a[14] - a[8] * a[6] * a[13] - a[12] * a[5] * a[10] + a[12] * a[6] * a[9]
  inv[1] = -a[1] * a[10] * a[15] + a[1] * a[11] * a[14] + a[9] * a[2] * a[15] - a[9] * a[3] * a[14] - a[13] * a[2] * a[11] + a[13] * a[3] * a[10]
  inv[5] = a[0] * a[10] * a[15] - a[0] * a[11] * a[14] - a[8] * a[2] * a[15] + a[8] * a[3] * a[14] + a[12] * a[2] * a[11] - a[12] * a[3] * a[10]
  inv[9] = -a[0] * a[9] * a[15] + a[0] * a[11] * a[13] + a[8] * a[1] * a[15] - a[8] * a[3] * a[13] - a[12] * a[1] * a[11] + a[12] * a[3] * a[9]
  inv[13] = a[0] * a[9] * a[14] - a[0] * a[10] * a[13] - a[8] * a[1] * a[14] + a[8] * a[2] * a[13] + a[12] * a[1] * a[10] - a[12] * a[2] * a[9]
  inv[2] = a[1] * a[6] * a[15] - a[1] * a[7] * a[14] - a[5] * a[2] * a[15] + a[5] * a[3] * a[14] + a[13] * a[2] * a[7] - a[13] * a[3] * a[6]
  inv[6] = -a[0] * a[6] * a[15] + a[0] * a[7] * a[14] + a[4] * a[2] * a[15] - a[4] * a[3] * a[14] - a[12] * a[2] * a[7] + a[12] * a[3] * a[6]
  inv[10] = a[0] * a[5] * a[15] - a[0] * a[7] * a[13] - a[4] * a[1] * a[15] + a[4] * a[3] * a[13] + a[12] * a[1] * a[7] - a[12] * a[3] * a[5]
  inv[14] = -a[0] * a[5] * a[14] + a[0] * a[6] * a[13] + a[4] * a[1] * a[14] - a[4] * a[2] * a[13] - a[12] * a[1] * a[6] + a[12] * a[2] * a[5]
  inv[3] = -a[1] * a[6] * a[11] + a[1] * a[7] * a[10] + a[5] * a[2] * a[11] - a[5] * a[3] * a[10] - a[9] * a[2] * a[7] + a[9] * a[3] * a[6]
  inv[7] = a[0] * a[6] * a[11] - a[0] * a[7] * a[10] - a[4] * a[2] * a[11] + a[4] * a[3] * a[10] + a[8] * a[2] * a[7] - a[8] * a[3] * a[6]
  inv[11] = -a[0] * a[5] * a[11] + a[0] * a[7] * a[9] + a[4] * a[1] * a[11] - a[4] * a[3] * a[9] - a[8] * a[1] * a[7] + a[8] * a[3] * a[5]
  inv[15] = a[0] * a[5] * a[10] - a[0] * a[6] * a[9] - a[4] * a[1] * a[10] + a[4] * a[2] * a[9] + a[8] * a[1] * a[6] - a[8] * a[2] * a[5]
  let det = a[0] * inv[0] + a[1] * inv[4] + a[2] * inv[8] + a[3] * inv[12]
  if (det === 0) throw new Error('singular matrix')
  det = 1 / det
  for (let i = 0; i < 16; i++) inv[i] *= det
  return inv
}

/** Transform point [x,y,z] by column-major matrix. */
export function transformPoint(m, p) {
  return [
    m[0] * p[0] + m[4] * p[1] + m[8] * p[2] + m[12],
    m[1] * p[0] + m[5] * p[1] + m[9] * p[2] + m[13],
    m[2] * p[0] + m[6] * p[1] + m[10] * p[2] + m[14],
  ]
}

/** Append raw bytes to the BIN buffer (4-byte aligned), returning {viewIndex, accessorIndex}. */
export function appendAccessor(json, binChunks, data, type, componentTypeCode, target) {
  // binChunks: array of Buffers we will concat at the end — track offsets
  let byteOffset = binChunks.reduce((n, b) => n + b.length, 0)
  const pad = (4 - (byteOffset % 4)) % 4
  if (pad) binChunks.push(Buffer.alloc(pad))
  byteOffset -= 0 // recompute after pad
  byteOffset = binChunks.reduce((n, b) => n + b.length, 0)
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(data.buffer, data.byteOffset, data.byteLength)
  binChunks.push(Buffer.from(buf))
  const byteLength = buf.length
  json.bufferViews.push({ buffer: 0, byteOffset, byteLength, ...(target ? { target } : {}) })
  const viewIndex = json.bufferViews.length - 1
  const count = byteLength / (componentBytes(componentTypeCode) * typeCount(type))
  json.accessors.push({
    bufferView: viewIndex,
    componentType: componentTypeCode,
    count,
    type,
  })
  return { accessorIndex: json.accessors.length - 1, viewIndex }
}

export function componentBytes(ct) {
  return { 5120: 1, 5121: 1, 5122: 2, 5123: 2, 5125: 4, 5126: 4 }[ct]
}

export function typeCount(type) {
  return { SCALAR: 1, VEC2: 2, VEC3: 3, VEC4: 4, MAT4: 16 }[type]
}

export function writeGlb(filePath, json, binChunks) {
  const bin = binChunks && binChunks.length ? Buffer.concat(binChunks) : undefined
  fs.writeFileSync(filePath, buildGlb(json, bin))
}
