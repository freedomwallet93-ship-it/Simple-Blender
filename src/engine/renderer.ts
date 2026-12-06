/**
 * renderer.ts — deterministic, frame-by-frame client-side video rendering.
 *
 * The renderer never touches React: it builds a standalone SceneGraph from
 * the scene document, steps through every frame at a FIXED deltaTime
 * (t = frame / fps — immune to slow machines / dropped frames), renders it
 * into an offscreen canvas with its own WebGLRenderer, and encodes the
 * frames with WebCodecs + mp4-muxer / webm-muxer.
 *
 * Fallbacks: if WebCodecs is unavailable (or the codec is unsupported) it
 * falls back to MediaRecorder (slower, wall-clock paced, still correct in
 * content because frame times are sampled at fixed t).
 */

import * as THREE from 'three'
import type { SceneJSON } from '../schema/sceneSchema'
import { withSceneDefaults } from '../schema/sceneSchema'
import { buildSceneGraph, collectSceneObjects } from './buildSceneGraph'
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js'
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js'
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js'
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js'
import { drawHud } from './overlays'
import { getState } from '../store'

/* ------------------------------------------------------------------ */
/* Public types                                                        */
/* ------------------------------------------------------------------ */

export type VideoFormat = 'mp4' | 'webm'

export interface RenderProgress {
  frame: number
  total: number
  percent: number
  phase: 'setup' | 'loading models' | 'render' | 'encode' | 'finalize'
}

export interface RenderVideoOptions {
  fps?: number
  width?: number
  height?: number
  format?: VideoFormat
  bitrate?: number
  /** Override the scene document (defaults to the current studio scene). */
  scene?: SceneJSON
  onProgress?: (p: RenderProgress) => void
  /** Mirror progress onto `window.__studioRenderProgress` (for headless polling). */
  trackProgress?: boolean
  /** Trigger a browser download when finished. */
  download?: boolean
  /** Include a base64 copy of the video in the result (used by headless/Playwright). */
  includeBase64?: boolean
  /** Abort mid-render. */
  signal?: AbortSignal
}

export interface RenderVideoResult {
  ok: boolean
  error?: string
  blob?: Blob
  url?: string
  filename?: string
  base64?: string
  codec?: string
  width?: number
  height?: number
  fps?: number
  frames?: number
  duration?: number
  elapsedMs?: number
  /** True when WebCodecs was unavailable and MediaRecorder (wall-clock) was used. */
  fallback?: boolean
}

/* ------------------------------------------------------------------ */
/* Small utilities                                                     */
/* ------------------------------------------------------------------ */

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
const nextAnimationFrame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))

function toEven(n: number): number {
  const v = Math.max(16, Math.round(n))
  return v % 2 === 0 ? v : v + 1
}

function slugify(name: string): string {
  return (
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'scene'
  )
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const fr = new FileReader()
    fr.onload = () => resolve((fr.result as string).split(',')[1] ?? '')
    fr.onerror = () => reject(fr.error)
    fr.readAsDataURL(blob)
  })
}

function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 10_000)
}

/* ------------------------------------------------------------------ */
/* Codec negotiation                                                   */
/* ------------------------------------------------------------------ */

interface EncoderPlan {
  kind: 'webcodecs'
  codec: string
  mux: 'mp4' | 'webm'
  mime: string
}

const AVC_CANDIDATES = ['avc1.42001f', 'avc1.4d0028', 'avc1.640032', 'avc1.42E01E']
const VP_CANDIDATES: { codec: string; muxCodec: 'V_VP8' | 'V_VP9'; mime: string }[] = [
  { codec: 'vp8', muxCodec: 'V_VP8', mime: 'video/webm' },
  { codec: 'vp09.00.10.08', muxCodec: 'V_VP9', mime: 'video/webm' },
]

async function pickEncoderPlan(width: number, height: number, fps: number, bitrate: number, format: VideoFormat): Promise<EncoderPlan | null> {
  const VE = (window as any).VideoEncoder
  if (typeof VE !== 'function' || typeof (window as any).VideoFrame !== 'function') return null

  const tryCodec = async (codec: string, mux: 'mp4' | 'webm') => {
    try {
      const support = await VE.isConfigSupported({
        codec,
        width,
        height,
        bitrate,
        framerate: fps,
        ...(mux === 'mp4' ? { avc: { format: 'avc' as const } } : {}),
      })
      return support?.supported === true
    } catch {
      return false
    }
  }

  if (format === 'mp4') {
    for (const codec of AVC_CANDIDATES) {
      if (await tryCodec(codec, 'mp4')) return { kind: 'webcodecs', codec, mux: 'mp4', mime: 'video/mp4' }
    }
    // fall back to webm if H.264 is unavailable
    for (const c of VP_CANDIDATES) {
      if (await tryCodec(c.codec, 'webm')) return { kind: 'webcodecs', codec: c.codec, mux: 'webm', mime: c.mime }
    }
  } else {
    for (const c of VP_CANDIDATES) {
      if (await tryCodec(c.codec, 'webm')) return { kind: 'webcodecs', codec: c.codec, mux: 'webm', mime: c.mime }
    }
    for (const codec of AVC_CANDIDATES) {
      if (await tryCodec(codec, 'mp4')) return { kind: 'webcodecs', codec, mux: 'mp4', mime: 'video/mp4' }
    }
  }
  return null
}

/* ------------------------------------------------------------------ */
/* Main entry point                                                    */
/* ------------------------------------------------------------------ */

/* ------------------------------------------------------------------ */
/* Render pipeline: tone mapping + studio IBL + optional bloom         */
/* ------------------------------------------------------------------ */

interface RenderPipeline {
  /** Draw one 3D frame (through bloom composer when configured). */
  render3D: () => void
  dispose: () => void
}

function createRenderPipeline(
  renderer: THREE.WebGLRenderer,
  doc: SceneJSON,
  scene: THREE.Scene,
  camera: THREE.Camera,
): RenderPipeline {
  // filmic tone mapping (settings.toneMapping: 'aces' default | 'none')
  renderer.toneMapping = doc.settings?.toneMapping === 'none' ? THREE.NoToneMapping : THREE.ACESFilmicToneMapping
  renderer.toneMappingExposure = doc.settings?.toneMappingExposure ?? 1.08

  // offline procedural studio IBL — zero network, big quality win on CPU renders
  let envRT: THREE.WebGLRenderTarget | null = null
  let pmrem: THREE.PMREMGenerator | null = null
  if (doc.settings?.environment !== false) {
    pmrem = new THREE.PMREMGenerator(renderer)
    const room = new RoomEnvironment()
    envRT = pmrem.fromScene(room, 0.04)
    scene.environment = envRT.texture
    scene.environmentIntensity = 0.45
    room.traverse((o: any) => {
      o.geometry?.dispose?.()
      const m = o.material
      if (m) (Array.isArray(m) ? m : [m]).forEach((mm: any) => mm.dispose?.())
    })
  }

  // optional bloom (batteries, nerves, energy arcs)
  let composer: EffectComposer | null = null
  const bloom = doc.settings?.bloom
  if (bloom) {
    composer = new EffectComposer(renderer)
    composer.addPass(new RenderPass(scene, camera))
    composer.addPass(
      new UnrealBloomPass(
        new THREE.Vector2(renderer.domElement.width, renderer.domElement.height),
        bloom.strength ?? 0.6,
        bloom.radius ?? 0.4,
        bloom.threshold ?? 0.85,
      ),
    )
    composer.addPass(new OutputPass()) // tone map + sRGB on the final blit
    composer.setSize(renderer.domElement.width, renderer.domElement.height)
  }

  return {
    render3D: () => {
      if (composer) composer.render()
      else renderer.render(scene, camera)
    },
    dispose: () => {
      composer?.dispose?.()
      envRT?.texture.dispose()
      pmrem?.dispose?.()
      scene.environment = null
    },
  }
}

/**
 * Await every async .glb load under `root`. createGltfGroup stores a
 * `userData.readyPromise` that always settles (resolve even on error), so a
 * missing model can never hang a render — but a loading one must finish before
 * frame 0 or it renders as the 1x1x1 placeholder box.
 */
async function awaitSceneReady(root: THREE.Object3D): Promise<void> {
  const promises: Promise<unknown>[] = []
  root.traverse((o) => {
    const p = o.userData?.readyPromise
    if (p && typeof p.then === 'function') promises.push(p as Promise<unknown>)
  })
  if (promises.length) {
    await Promise.all(promises)
  }
}

export async function renderVideo(options: RenderVideoOptions = {}): Promise<RenderVideoResult> {
  const startedAt = performance.now()
  const doc = withSceneDefaults(options.scene ?? getState().scene)

  const fps = Math.max(1, Math.round(options.fps ?? doc.settings?.fps ?? 30))
  const width = toEven(options.width ?? doc.settings?.width ?? 1280)
  const height = toEven(options.height ?? doc.settings?.height ?? 720)
  const requestedFormat: VideoFormat = options.format ?? 'mp4'
  const bitrate = options.bitrate ?? 8_000_000
  const duration = doc.settings?.duration ?? 5
  const total = Math.max(1, Math.round(duration * fps))

  const progress = (p: RenderProgress) => {
    if (options.trackProgress !== false) {
      ;(window as any).__studioRenderProgress = { ...p, updatedAt: Date.now() }
    }
    options.onProgress?.(p)
  }

  progress({ frame: 0, total, percent: 0, phase: 'setup' })

  if (options.signal?.aborted) return { ok: false, error: 'aborted' }

  /* --- build a standalone scene + renderer --- */
  const canvas = document.createElement('canvas')
  canvas.width = width
  canvas.height = height

  let renderer: THREE.WebGLRenderer
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true, alpha: false, stencil: true })
  } catch (e) {
    return { ok: false, error: `WebGL unavailable: ${(e as Error).message}` }
  }
  renderer.setPixelRatio(1)
  renderer.setSize(width, height, false)
  renderer.shadowMap.enabled = doc.settings?.shadow !== false
  renderer.shadowMap.type = THREE.PCFSoftShadowMap
  renderer.outputColorSpace = THREE.SRGBColorSpace
  renderer.localClippingEnabled = true // clipping-plane cutaways (stencil caps too)

  const graph = buildSceneGraph(doc)
  // aspect matches output
  graph.camera.aspect = width / height
  graph.camera.updateProjectionMatrix()

  // wait for async .glb loads before stepping any frames (bug: grey placeholders)
  progress({ frame: 0, total, percent: 0, phase: 'loading models' })
  await awaitSceneReady(graph.root)
  const pipeline = createRenderPipeline(renderer, doc, graph.scene, graph.camera)

  // 2D HUD composited on top of every frame (overlays + captions)
  const overlayCanvas = document.createElement('canvas')
  overlayCanvas.width = width
  overlayCanvas.height = height
  const overlayCtx = overlayCanvas.getContext('2d')!
  const outputCanvas = document.createElement('canvas')
  outputCanvas.width = width
  outputCanvas.height = height
  const outputCtx = outputCanvas.getContext('2d')!
  const objectsMap = collectSceneObjects(graph.root)

  const renderFrame = (t: number) => {
    graph.applyTime(t)
    pipeline.render3D()
    if ((doc.overlays && doc.overlays.length) || doc.captions) {
      drawHud(overlayCtx, doc, t, graph.camera, width, height, objectsMap)
      outputCtx.drawImage(canvas, 0, 0)
      outputCtx.drawImage(overlayCanvas, 0, 0)
    } else {
      outputCtx.drawImage(canvas, 0, 0)
    }
  }

  const filename = `${slugify(doc.name ?? 'scene')}-${width}x${height}-${fps}fps.${requestedFormat}`

  try {
    const plan = await pickEncoderPlan(width, height, fps, bitrate, requestedFormat)

    let result: { blob: Blob; codec: string }
    if (plan) {
      result = await encodeWithWebCodecs({ canvas: outputCanvas, renderFrame, total, fps, width, height, bitrate, plan, progress, signal: options.signal })
    } else {
      result = await encodeWithMediaRecorder({ canvas: outputCanvas, renderFrame, total, fps, plan: { mime: requestedFormat === 'mp4' ? 'video/mp4' : 'video/webm' }, progress, signal: options.signal })
    }

    const url = URL.createObjectURL(result.blob)
    if (options.download) downloadBlob(result.blob, filename)

    const base64 = options.includeBase64 ? await blobToBase64(result.blob) : undefined

    progress({ frame: total, total, percent: 100, phase: 'finalize' })

    return {
      ok: true,
      blob: result.blob,
      url,
      filename,
      base64,
      codec: result.codec,
      width,
      height,
      fps,
      frames: total,
      duration: total / fps,
      elapsedMs: Math.round(performance.now() - startedAt),
      fallback: !plan,
    }
  } catch (e) {
    const msg = (e as Error)?.message ?? String(e)
    return { ok: false, error: msg === 'aborted' ? 'aborted' : `Render failed: ${msg}` }
  } finally {
    pipeline?.dispose?.()
    graph.dispose()
    renderer.dispose()
  }
}

/* ------------------------------------------------------------------ */
/* WebCodecs path                                                      */
/* ------------------------------------------------------------------ */

async function encodeWithWebCodecs(args: {
  canvas: HTMLCanvasElement
  renderFrame: (t: number) => void
  total: number
  fps: number
  width: number
  height: number
  bitrate: number
  plan: EncoderPlan
  progress: (p: RenderProgress) => void
  signal?: AbortSignal
}): Promise<{ blob: Blob; codec: string }> {
  const { canvas, renderFrame, total, fps, width, height, bitrate, plan, progress, signal } = args

  // dynamic import keeps the initial bundle lean
  let muxer: any
  let target: any
  if (plan.mux === 'mp4') {
    const mod = await import('mp4-muxer')
    target = new mod.ArrayBufferTarget()
    muxer = new mod.Muxer({
      target,
      video: { codec: 'avc', width, height, frameRate: fps },
      fastStart: 'in-memory',
      firstTimestampBehavior: 'offset',
    })
  } else {
    const mod = await import('webm-muxer')
    target = new mod.ArrayBufferTarget()
    const webmCodec = plan.codec.startsWith('vp09') ? 'V_VP9' : plan.codec.startsWith('avc') ? 'V_VP8' : plan.codec === 'vp8' ? 'V_VP8' : 'V_VP9'
    muxer = new mod.Muxer({
      target,
      video: { codec: webmCodec as any, width, height, frameRate: fps },
      firstTimestampBehavior: 'offset',
    })
  }

  let encodeError: Error | null = null
  const VideoEncoderCtor = (window as any).VideoEncoder
  const VideoFrameCtor = (window as any).VideoFrame

  const encoder = new VideoEncoderCtor({
    output: (chunk: any, meta: any) => muxer.addVideoChunk(chunk, meta),
    error: (e: any) => {
      encodeError = e instanceof Error ? e : new Error(String(e))
    },
  })

  encoder.configure({
    codec: plan.codec,
    width,
    height,
    bitrate,
    framerate: fps,
    latencyMode: 'quality',
    ...(plan.mux === 'mp4' ? { avc: { format: 'avc' } } : {}),
  })

  // Exact deterministic timestamps: frame i sits at round(i * 1e6 / fps).
  // Per-frame duration is the exact delta between consecutive timestamps so
  // ffprobe reports frames === round(duration * fps) and an exact duration
  // (equals the constant round(1e6 / fps) whenever 1e6 divides evenly).
  const us = 1_000_000 / fps
  const tsAt = (i: number) => Math.round(i * us)
  const keyInterval = Math.max(1, fps * 2)

  for (let i = 0; i < total; i++) {
    if (signal?.aborted) {
      try {
        encoder.close()
      } catch {
        /* ignore */
      }
      throw new Error('aborted')
    }
    if (encodeError) throw encodeError

    renderFrame(i / fps)

    const frame = new VideoFrameCtor(canvas, {
      timestamp: tsAt(i),
      duration: tsAt(i + 1) - tsAt(i),
    })
    encoder.encode(frame, { keyFrame: i % keyInterval === 0 })
    frame.close()

    // backpressure: keep the encode queue shallow so no frame is dropped
    while (encoder.encodeQueueSize > 4) await sleep(2)

    progress({ frame: i + 1, total, percent: Math.round(((i + 1) / total) * 100), phase: i + 1 === total ? 'encode' : 'render' })
  }

  // drain every queued frame before muxing
  while (encoder.encodeQueueSize > 0) await sleep(2)
  await encoder.flush()
  encoder.close()
  if (encodeError) throw encodeError

  progress({ frame: total, total, percent: 100, phase: 'finalize' })
  muxer.finalize()

  const buffer: ArrayBuffer = target.buffer
  const blob = new Blob([buffer], { type: plan.mime })
  return { blob, codec: plan.codec }
}

/* ------------------------------------------------------------------ */
/* MediaRecorder fallback (wall-clock paced)                           */
/* ------------------------------------------------------------------ */

async function encodeWithMediaRecorder(args: {
  canvas: HTMLCanvasElement
  renderFrame: (t: number) => void
  total: number
  fps: number
  plan: { mime: string }
  progress: (p: RenderProgress) => void
  signal?: AbortSignal
}): Promise<{ blob: Blob; codec: string }> {
  const { canvas, renderFrame, total, fps, plan, progress } = args

  const mr = (window as any).MediaRecorder
  if (typeof mr !== 'function') throw new Error('WebCodecs and MediaRecorder are both unavailable in this browser.')

  const supported = mr.isTypeSupported?.(plan.mime) ? plan.mime : mr.isTypeSupported?.('video/webm;codecs=vp8') ? 'video/webm;codecs=vp8' : ''
  if (!supported) throw new Error('No supported video encoder found in this browser.')

  const stream = canvas.captureStream(fps)
  const chunks: BlobPart[] = []
  const recorder = new mr(stream, { mimeType: supported, videoBitsPerSecond: 8_000_000 })

  recorder.addEventListener('dataavailable', (e: any) => {
    if (e.data && e.data.size > 0) chunks.push(e.data)
  })
  const stopped = new Promise<void>((resolve) => {
    recorder.onstop = () => resolve()
  })
  recorder.start(200)

  const msPerFrame = 1000 / fps
  try {
    for (let i = 0; i < total; i++) {
      if (args.signal?.aborted) throw new Error('aborted')
      renderFrame(i / fps)
      await sleep(msPerFrame) // wall-clock pacing required by MediaRecorder timestamps
      progress({ frame: i + 1, total, percent: Math.round(((i + 1) / total) * 100), phase: 'render' })
    }
    recorder.stop()
    await stopped
  } finally {
    stream.getTracks().forEach((t: any) => t.stop())
  }

  const type = supported.split(';')[0]
  const blob = new Blob(chunks, { type })
  if (blob.size === 0) throw new Error('MediaRecorder produced no data.')
  return { blob, codec: supported }
}

/* ------------------------------------------------------------------ */
/* Contact sheet (fast QA)                                             */
/* ------------------------------------------------------------------ */

export interface ContactSheetOptions {
  /** Explicit timestamps (seconds) to capture. */
  times?: number[]
  /** Evenly spaced sample count when `times` is omitted. Default 12. */
  count?: number
  /** Grid columns. Default: up to 4. */
  cols?: number
  /** Cell width in px (height follows the scene aspect). Default 320. */
  cellWidth?: number
  /** Override the scene document. */
  scene?: SceneJSON
}

export interface ContactSheetResult {
  ok: boolean
  error?: string
  /** Base64 PNG of the labeled contact sheet. */
  base64?: string
  width?: number
  height?: number
  times?: number[]
}

/**
 * Fast QA: render only the requested timestamps into ONE labeled PNG
 * contact sheet — seconds instead of a full video, so agents can verify
 * framing, lighting, overlays and collisions before a full render.
 */
export async function renderContactSheet(options: ContactSheetOptions = {}): Promise<ContactSheetResult> {
  try {
    const doc = withSceneDefaults(options.scene ?? getState().scene)
    const duration = doc.settings?.duration ?? 5

    let times = (options.times ?? []).filter((t) => Number.isFinite(t) && t >= 0).sort((a, b) => a - b)
    if (times.length === 0) {
      const n = Math.max(1, Math.min(48, Math.round(options.count ?? 12)))
      times = n === 1 ? [0] : Array.from({ length: n }, (_, i) => (i / (n - 1)) * duration)
    }

    const cellW = Math.max(64, Math.round(options.cellWidth ?? 320))
    const aspect = (doc.settings?.width ?? 1280) / (doc.settings?.height ?? 720)
    const cellH = Math.max(64, Math.round(cellW / aspect))
    const cols = Math.max(1, Math.min(times.length, Math.round(options.cols ?? Math.min(4, times.length))))
    const rows = Math.ceil(times.length / cols)
    const pad = 8
    const labelH = 30
    const sheetW = cols * cellW + (cols + 1) * pad
    const sheetH = rows * (cellH + labelH) + (rows + 1) * pad

    const glCanvas = document.createElement('canvas')
    glCanvas.width = cellW
    glCanvas.height = cellH
    const renderer = new THREE.WebGLRenderer({ canvas: glCanvas, antialias: true, preserveDrawingBuffer: true, alpha: false, stencil: true })
    renderer.setPixelRatio(1)
    renderer.setSize(cellW, cellH, false)
    renderer.shadowMap.enabled = doc.settings?.shadow !== false
    renderer.shadowMap.type = THREE.PCFSoftShadowMap
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.localClippingEnabled = true

    const graph = buildSceneGraph(doc)
    graph.camera.aspect = cellW / cellH
    graph.camera.updateProjectionMatrix()

    // wait for async .glb loads before the first cell (bug: grey placeholders)
    await awaitSceneReady(graph.root)
    const pipeline = createRenderPipeline(renderer, doc, graph.scene, graph.camera)

    const overlayCanvas = document.createElement('canvas')
    overlayCanvas.width = cellW
    overlayCanvas.height = cellH
    const overlayCtx = overlayCanvas.getContext('2d')!
    const cellCanvas = document.createElement('canvas')
    cellCanvas.width = cellW
    cellCanvas.height = cellH
    const cellCtx = cellCanvas.getContext('2d')!
    const objectsMap = collectSceneObjects(graph.root)

    const sheet = document.createElement('canvas')
    sheet.width = sheetW
    sheet.height = sheetH
    const ctx = sheet.getContext('2d')!
    ctx.fillStyle = '#0b0b0e'
    ctx.fillRect(0, 0, sheetW, sheetH)

    for (let i = 0; i < times.length; i++) {
      const t = times[i]
      graph.applyTime(t)
      pipeline.render3D()

      cellCtx.drawImage(glCanvas, 0, 0)
      if ((doc.overlays && doc.overlays.length) || doc.captions) {
        drawHud(overlayCtx, doc, t, graph.camera, cellW, cellH, objectsMap)
        cellCtx.drawImage(overlayCanvas, 0, 0)
      }

      const col = i % cols
      const row = Math.floor(i / cols)
      const x = pad + col * (cellW + pad)
      const y = pad + row * (cellH + labelH + pad)
      cellCtx.strokeStyle = '#2e2e36'
      cellCtx.strokeRect(0.5, 0.5, cellW - 1, cellH - 1)
      ctx.drawImage(cellCanvas, x, y)

      // label
      const label = `t = ${t.toFixed(2)}s`
      ctx.font = `600 15px Inter, 'Segoe UI', system-ui, sans-serif`
      const lw = ctx.measureText(label).width
      ctx.fillStyle = '#ff7a1a'
      roundRectPath(ctx, x + 6, y + cellH + 5, lw + 16, 20, 6)
      ctx.fill()
      ctx.fillStyle = '#17110a'
      ctx.textBaseline = 'middle'
      ctx.textAlign = 'left'
      ctx.fillText(label, x + 14, y + cellH + 15)
    }

    const base64 = sheet.toDataURL('image/png').split(',')[1] ?? ''
    pipeline.dispose()
    graph.dispose()
    renderer.dispose()

    return { ok: true, base64, width: sheetW, height: sheetH, times }
  } catch (e) {
    return { ok: false, error: (e as Error)?.message ?? String(e) }
  }
}

function roundRectPath(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}
