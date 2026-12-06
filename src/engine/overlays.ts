/**
 * overlays.ts — native 2D explainer HUD drawn on top of every rendered frame.
 *
 * One pure drawing function shared by:
 *  - the interactive viewport (DOM canvas overlay, redrawn each frame)
 *  - the batch renderer (offscreen 2D canvas composited under VideoFrame)
 *
 * Supports: calloutPill, stepBanner, timer, pointerArrow (screen targets OR
 * auto-projected 3D objects) and multi-word karaoke captions.
 *
 * Layout rules (9:16 Shorts safe):
 *  - sizes scale by min(width, height) / 1080 (never blow up on tall canvases)
 *  - every label auto-shrinks to fit within 88% of the viewport width
 *  - pill/banner positions are clamped inside 4% safe margins
 *  - overlays pop in over 0.14s (alpha + slight scale ease-out)
 */

import * as THREE from 'three'
import type { Overlay, SceneJSON } from '../schema/sceneSchema'

const FONT_STACK = "Inter, 'Segoe UI', system-ui, -apple-system, sans-serif"
const POP_SECONDS = 0.14
const MAX_WIDTH_FRACTION = 0.88
const SAFE_MARGIN = 0.04

/** All px sizes are authored against a 1080 reference and scaled by the SMALLER side. */
function scaleFor(width: number, height: number): number {
  return Math.min(width, height) / 1080
}

function isActive(o: Overlay, t: number, duration: number): boolean {
  const start = o.start ?? 0
  const end = o.end ?? duration
  return t >= start && t < end
}

/** 0..1 pop-in progress: alpha ramps, scale eases from 0.86 → 1 over 0.14s. */
function popIn(t: number, start: number): { alpha: number; scale: number } {
  const p = Math.min(1, Math.max(0, (t - start) / POP_SECONDS))
  if (p >= 1) return { alpha: 1, scale: 1 }
  const ease = 1 - Math.pow(1 - p, 3) // ease-out cubic
  return { alpha: p, scale: 0.86 + 0.14 * ease }
}

/** Resolve overlay position: `anchor: [x,y]` (README) or xPercent/yPercent fields. */
export function posOf(o: { anchor?: [number, number]; xPercent?: number; yPercent?: number }, dfltX: number, dfltY: number): [number, number] {
  if (o.anchor && o.anchor.length === 2) return [o.anchor[0], o.anchor[1]]
  return [o.xPercent ?? dfltX, o.yPercent ?? dfltY]
}

/** Clamp a pill's CENTER so the box [x-w/2, x+w/2] stays inside safe margins. */
function clampCenter(cx: number, w: number, width: number): number {
  const min = width * SAFE_MARGIN + w / 2
  const max = width * (1 - SAFE_MARGIN) - w / 2
  if (min > max) return width / 2 // pathological: box wider than safe area → center
  return Math.min(max, Math.max(min, cx))
}

/** Shrink font px until text fits maxWidth (or hit minPx). Returns px. */
function fitFontPx(ctx: CanvasRenderingContext2D, text: string, weight: string, px: number, family: string, maxWidth: number): number {
  let size = Math.max(10, Math.round(px))
  for (let i = 0; i < 40; i++) {
    ctx.font = `${weight} ${size}px ${family}`
    if (ctx.measureText(text).width <= maxWidth) break
    size = Math.max(10, Math.floor(size * 0.94))
  }
  return size
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number) {
  const rr = Math.min(r, w / 2, h / 2)
  ctx.beginPath()
  ctx.moveTo(x + rr, y)
  ctx.arcTo(x + w, y, x + w, y + h, rr)
  ctx.arcTo(x + w, y + h, x, y + h, rr)
  ctx.arcTo(x, y + h, x, y, rr)
  ctx.arcTo(x, y, x + w, y, rr)
  ctx.closePath()
}

/** Draw a rounded pill. Font auto-fits `maxW`; position clamped inside margins. */
function pill(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  opts: {
    weight: string
    px: number
    color: string
    bg: string
    paddingX: number
    paddingY: number
    width: number
    align?: 'center' | 'left'
  },
) {
  const maxTextW = opts.width * MAX_WIDTH_FRACTION - opts.paddingX * 2
  const px = fitFontPx(ctx, text, opts.weight, opts.px, FONT_STACK, maxTextW)
  ctx.font = `${opts.weight} ${px}px ${FONT_STACK}`
  const tw = ctx.measureText(text).width
  const h = ctx.measureText('M').width * 0.6 + opts.paddingY * 2
  const w = tw + opts.paddingX * 2
  const alignedX = opts.align === 'left' ? cx : clampCenter(cx, w, opts.width)
  const x = opts.align === 'left' ? Math.min(cx, opts.width * (1 - SAFE_MARGIN) - w) : alignedX - w / 2
  const y = cy - h / 2

  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 12
  ctx.shadowOffsetY = 2
  ctx.fillStyle = opts.bg
  roundRect(ctx, x, y, w, h, h / 2)
  ctx.fill()
  ctx.restore()

  ctx.fillStyle = opts.color
  ctx.textAlign = opts.align === 'left' ? 'left' : 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, opts.align === 'left' ? x + opts.paddingX : x + w / 2, cy + 1)
  return { x, y, w, h, px }
}

function formatTime(seconds: number): string {
  const s = Math.max(0, seconds)
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

const _v = new THREE.Vector3()

/** Project a world position to viewport percent coordinates. Returns null when behind the camera. */
function projectToPercent(world: THREE.Vector3, camera: THREE.Camera): [number, number] | null {
  _v.copy(world)
  _v.applyMatrix4(camera.matrixWorldInverse)
  if (_v.z > -0.001) return null
  _v.copy(world).project(camera)
  return [(_v.x * 0.5 + 0.5) * 100, (-_v.y * 0.5 + 0.5) * 100]
}

/* ------------------------------------------------------------------ */
/* Karaoke captions                                                    */
/* ------------------------------------------------------------------ */

/**
 * Group words into phrase bands of up to 3 consecutive words (breaking on
 * time gaps > 0.4s) so the active word pops inside a readable phrase.
 */
function phraseAround(words: { text: string; start: number; end: number }[], activeIdx: number): { idx: number; gapBefore: boolean; gapAfter: boolean }[] {
  const GAP = 0.4
  const maxPhrase = 3
  // bounds/shape guards: hand-written scenes and multi-frame --sheet renders can
  // feed arbitrary word timestamps — never read .start/.end off a missing word
  if (!Array.isArray(words) || !words[activeIdx]) {
    return [{ idx: activeIdx, gapBefore: false, gapAfter: false }]
  }
  const time = (i: number): [number, number] | null => {
    const w = words[i]
    if (!w || typeof w.start !== 'number' || typeof w.end !== 'number' || !isFinite(w.start) || !isFinite(w.end)) return null
    return [w.start, w.end]
  }
  const out = [{ idx: activeIdx, gapBefore: false, gapAfter: false }]
  // extend forward
  for (let j = activeIdx + 1; j < words.length && out.length < maxPhrase; j++) {
    const cur = time(j)
    const prev = time(j - 1)
    if (!cur || !prev) break
    if (cur[0] - prev[1] > GAP) break
    out.push({ idx: j, gapBefore: false, gapAfter: false })
  }
  // extend backward
  for (let j = activeIdx - 1; j >= 0 && out.length < maxPhrase; j--) {
    const cur = time(j + 1)
    const prev = time(j)
    if (!cur || !prev) break
    if (cur[0] - prev[1] > GAP) break
    out.unshift({ idx: j, gapBefore: false, gapAfter: false })
  }
  return out
}

function drawCaptions(
  ctx: CanvasRenderingContext2D,
  doc: SceneJSON,
  t: number,
  W: number,
  H: number,
  s: number,
) {
  const captions = doc.captions
  if (!Array.isArray(captions?.words) || captions.words.length === 0) return
  // only consider well-formed words (arbitrary sheet timestamps must never throw)
  const valid = (w: { start?: unknown; end?: unknown }): w is { text: string; start: number; end: number } =>
    !!w && typeof w.start === 'number' && typeof w.end === 'number' && isFinite(w.start) && isFinite(w.end)
  const activeIdx = captions.words.findIndex((w) => valid(w) && t >= w.start && t < w.end)
  if (activeIdx < 0) return

  const style = captions.style ?? {}
  const y = ((style.yPercent ?? 78) / 100) * H
  const highlight = style.highlightColor ?? '#ffd54a'
  const maxPx = Math.round((style.fontSize ?? 64) * s)
  const phrase = phraseAround(captions.words, activeIdx).filter(
    (p) => valid(captions.words[p.idx]) && typeof captions.words[p.idx].text === 'string',
  )
  if (phrase.length === 0) return

  // measure the whole phrase at candidate size, shrink to fit 88% width
  const words = phrase.map((p) => captions.words[p.idx])
  const spacePx = () => Math.round(maxPx * 0.28)
  let px = maxPx
  for (let i = 0; i < 40; i++) {
    ctx.font = `800 ${px}px ${FONT_STACK}`
    const total = words.reduce((acc, w) => acc + ctx.measureText(w.text).width, 0) + spacePx() * (words.length - 1)
    if (total <= W * MAX_WIDTH_FRACTION - 48 * s) break
    px = Math.max(12, Math.floor(px * 0.94))
  }
  ctx.font = `800 ${px}px ${FONT_STACK}`
  const space = spacePx()
  const widths = words.map((w) => ctx.measureText(w.text).width)
  const total = widths.reduce((a, b) => a + b, 0) + space * (words.length - 1)

  // soft dark band behind the phrase
  ctx.fillStyle = 'rgba(8,8,12,0.6)'
  roundRect(ctx, W / 2 - total / 2 - 30 * s, y - px * 0.78, total + 60 * s, px * 1.56, 22 * s)
  ctx.fill()

  // draw each word; active word pops in highlight color
  let x = W / 2 - total / 2
  ctx.textAlign = 'left'
  ctx.textBaseline = 'middle'
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    const cx = x + widths[i] / 2
    const isActiveWord = phrase[i].idx === activeIdx
    ctx.save()
    if (isActiveWord) {
      // pop: quick scale-down from 1.16 → 1 over 0.14s after the word starts
      const p = Math.min(1, Math.max(0, (t - w.start) / POP_SECONDS))
      const ease = 1 - Math.pow(1 - p, 3)
      const k = 1.16 - 0.16 * ease
      ctx.translate(cx, y)
      ctx.scale(k, k)
      ctx.font = `800 ${px}px ${FONT_STACK}`
      ctx.lineWidth = Math.max(2, px * 0.1)
      ctx.strokeStyle = 'rgba(0,0,0,0.9)'
      ctx.strokeText(w.text, -widths[i] / 2, 0)
      ctx.fillStyle = highlight
      ctx.fillText(w.text, -widths[i] / 2, 0)
    } else {
      // textAlign is 'left' — draw at the slot's left edge `x` (NOT the center
      // `cx`), otherwise every non-active word shifts right by half its width
      ctx.font = `800 ${px}px ${FONT_STACK}`
      ctx.lineWidth = Math.max(2, px * 0.09)
      ctx.strokeStyle = 'rgba(0,0,0,0.85)'
      ctx.strokeText(w.text, x, y)
      ctx.fillStyle = 'rgba(255,255,255,0.95)'
      ctx.fillText(w.text, x, y)
    }
    ctx.restore()
    x += widths[i] + space
  }
}

/* ------------------------------------------------------------------ */
/* Main HUD                                                            */
/* ------------------------------------------------------------------ */

/**
 * Draw the full 2D HUD (overlays + captions) for time `t`.
 * The caller owns the canvas and should size it to the output resolution.
 */
export function drawHud(
  ctx: CanvasRenderingContext2D,
  doc: SceneJSON,
  t: number,
  camera: THREE.Camera,
  width: number,
  height: number,
  objects: Map<string, THREE.Object3D>,
) {
  ctx.clearRect(0, 0, width, height)
  const duration = doc.settings?.duration ?? 5
  const s = scaleFor(width, height)
  const W = width
  const H = height

  ctx.save()
  ctx.textBaseline = 'middle'

  /* ---------- overlays ---------- */
  for (const o of doc.overlays ?? []) {
    if (!isActive(o, t, duration)) continue
    const pop = popIn(t, o.start ?? 0)
    const sO = s * pop.scale // pop scales font/box sizes
    ctx.save()
    ctx.globalAlpha = pop.alpha

    if (o.type === 'calloutPill') {
      const [px, py] = posOf(o, 50, 14)
      const x = (px / 100) * W
      const y = (py / 100) * H
      pill(ctx, o.text, x, y, {
        weight: '700',
        px: 44 * sO,
        color: o.color ?? '#ffffff',
        bg: o.background ?? 'rgba(255,122,26,0.92)',
        paddingX: 34 * sO,
        paddingY: 16 * sO,
        width: W,
      })
    } else if (o.type === 'stepBanner') {
      const [, py] = posOf(o, 50, 88)
      const y = (py / 100) * H
      const cx = W / 2
      const stepText = `STEP ${o.step}`
      // fit the combined banner within 88% width
      let px = Math.round(40 * sO)
      let stepW = 0
      let textW = 0
      let totalW = 0
      for (let i = 0; i < 40; i++) {
        ctx.font = `700 ${px}px ${FONT_STACK}`
        stepW = ctx.measureText(stepText).width + 44 * sO
        textW = ctx.measureText(o.text).width + 40 * sO
        totalW = stepW + textW + 8 * sO
        if (totalW <= W * MAX_WIDTH_FRACTION) break
        px = Math.max(12, Math.floor(px * 0.94))
      }
      const halfH = 34 * sO
      const x0 = clampCenter(cx, totalW, W) - totalW / 2

      ctx.fillStyle = 'rgba(16,16,20,0.88)'
      roundRect(ctx, x0, y - halfH, totalW, halfH * 2, 20 * sO)
      ctx.fill()

      ctx.fillStyle = '#ff7a1a'
      roundRect(ctx, x0, y - halfH, stepW, halfH * 2, 20 * sO)
      ctx.fill()
      ctx.fillStyle = 'rgba(16,16,20,0.88)'
      ctx.fillRect(x0 + stepW - 20 * sO, y - halfH, 22 * sO, halfH * 2)

      ctx.font = `700 ${px}px ${FONT_STACK}`
      ctx.textAlign = 'center'
      ctx.fillStyle = '#17110a'
      ctx.fillText(stepText, x0 + stepW / 2, y + 1)
      ctx.fillStyle = '#ffffff'
      ctx.fillText(o.text, x0 + stepW + textW / 2, y + 1)
    } else if (o.type === 'timer') {
      const [, py] = posOf(o, 50, 8)
      const y = (py / 100) * H
      const start = o.start ?? 0
      let value: number
      if (o.countUp === false) {
        value = Math.max(0, (o.to ?? duration) - (t - start))
      } else {
        value = (o.from ?? 0) + Math.max(0, t - start)
      }
      const text = `${o.label ? o.label + '  ' : ''}${formatTime(value)}`
      pill(ctx, text, W / 2, y, {
        weight: '800',
        px: 46 * sO,
        color: '#ffffff',
        bg: 'rgba(16,16,20,0.82)',
        paddingX: 30 * sO,
        paddingY: 14 * sO,
        width: W,
      })
    } else if (o.type === 'pointerArrow') {
      const from: [number, number] = o.from ?? [18, 72]
      let target: [number, number] | null = o.to ?? null
      if (!target && o.targetObjectId) {
        const obj = objects.get(o.targetObjectId)
        if (obj) {
          obj.getWorldPosition(_v)
          target = projectToPercent(_v, camera)
        }
      }
      if (!target) {
        ctx.restore()
        continue
      }

      const fx = (from[0] / 100) * W
      const fy = (from[1] / 100) * H
      const tx = (target[0] / 100) * W
      const ty = (target[1] / 100) * H
      const color = o.color ?? '#ffd54a'

      const mx = (fx + tx) / 2
      const my = (fy + ty) / 2
      const dx = tx - fx
      const dy = ty - fy
      const nx = -dy * 0.18
      const ny = dx * 0.18
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(2, 6 * sO)
      ctx.lineCap = 'round'
      ctx.setLineDash([14 * sO, 10 * sO])
      ctx.beginPath()
      ctx.moveTo(fx, fy)
      ctx.quadraticCurveTo(mx + nx, my + ny, tx, ty)
      ctx.stroke()
      ctx.setLineDash([])

      const ahx = tx - mx - nx
      const ahy = ty - my - ny
      const alen = Math.hypot(ahx, ahy) || 1
      const ux = ahx / alen
      const uy = ahy / alen
      const size = 26 * sO
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(tx, ty)
      ctx.lineTo(tx - ux * size - uy * size * 0.55, ty - uy * size + ux * size * 0.55)
      ctx.lineTo(tx - ux * size + uy * size * 0.55, ty - uy * size - ux * size * 0.55)
      ctx.closePath()
      ctx.fill()

      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(2, 4 * sO)
      ctx.beginPath()
      ctx.arc(tx, ty, 14 * sO, 0, Math.PI * 2)
      ctx.stroke()

      if (o.text) {
        pill(ctx, o.text, fx, fy, {
          weight: '700',
          px: 34 * sO,
          color: '#17110a',
          bg: color,
          paddingX: 24 * sO,
          paddingY: 12 * sO,
          width: W,
        })
      }
    }
    ctx.restore()
  }

  /* ---------- karaoke captions (safe lower-middle band) ---------- */
  drawCaptions(ctx, doc, t, W, H, s)

  ctx.restore()
}
