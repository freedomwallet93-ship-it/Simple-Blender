/**
 * overlays.ts — native 2D explainer HUD drawn on top of every rendered frame.
 *
 * One pure drawing function shared by:
 *  - the interactive viewport (DOM canvas overlay, redrawn each frame)
 *  - the batch renderer (offscreen 2D canvas composited under VideoFrame)
 *
 * Supports: calloutPill, stepBanner, timer, pointerArrow (screen targets OR
 * auto-projected 3D objects) and word-timed captions.
 */

import * as THREE from 'three'
import type { Overlay, SceneJSON } from '../schema/sceneSchema'

const FONT_STACK = "Inter, 'Segoe UI', system-ui, -apple-system, sans-serif"

/** All px sizes are authored against a 1080-height reference and scaled. */
function scaleFor(height: number): number {
  return height / 1080
}

function isActive(o: Overlay, t: number, duration: number): boolean {
  const start = o.start ?? 0
  const end = o.end ?? duration
  return t >= start && t < end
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

function pill(
  ctx: CanvasRenderingContext2D,
  text: string,
  cx: number,
  cy: number,
  opts: { font: string; color: string; bg: string; paddingX: number; paddingY: number; align?: 'center' | 'left' },
) {
  ctx.font = opts.font
  const tw = ctx.measureText(text).width
  const h = ctx.measureText('M').width * 0.6 + opts.paddingY * 2
  const w = tw + opts.paddingX * 2
  const x = opts.align === 'left' ? cx : cx - w / 2
  const y = cy - h / 2

  ctx.save()
  ctx.shadowColor = 'rgba(0,0,0,0.45)'
  ctx.shadowBlur = 12 * scaleFor(ctx.canvas.height)
  ctx.shadowOffsetY = 2 * scaleFor(ctx.canvas.height)
  ctx.fillStyle = opts.bg
  roundRect(ctx, x, y, w, h, h / 2)
  ctx.fill()
  ctx.restore()

  ctx.fillStyle = opts.color
  ctx.textAlign = opts.align === 'left' ? 'left' : 'center'
  ctx.textBaseline = 'middle'
  ctx.fillText(text, opts.align === 'left' ? x + opts.paddingX : cx, cy + 1)
  return { x, y, w, h }
}

function formatTime(seconds: number): string {
  const s = Math.max(0, seconds)
  const m = Math.floor(s / 60)
  const sec = Math.floor(s % 60)
  return `${String(m).padStart(2, '0')}:${String(sec).padStart(2, '0')}`
}

const _v = new THREE.Vector3()

/** Project a world position to viewport percent coordinates. Returns null when behind the camera. */
function projectToPercent(world: THREE.Vector3, camera: THREE.Camera, width: number, height: number): [number, number] | null {
  _v.copy(world)
  // behind-camera check in view space
  _v.applyMatrix4(camera.matrixWorldInverse)
  if (_v.z > -0.001) return null
  _v.copy(world).project(camera)
  return [(_v.x * 0.5 + 0.5) * 100, (-_v.y * 0.5 + 0.5) * 100]
}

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
  const s = scaleFor(height)
  const W = width
  const H = height

  ctx.save()
  ctx.textBaseline = 'middle'

  /* ---------- overlays ---------- */
  for (const o of doc.overlays ?? []) {
    if (!isActive(o, t, duration)) continue

    if (o.type === 'calloutPill') {
      const x = ((o.xPercent ?? 50) / 100) * W
      const y = ((o.yPercent ?? 14) / 100) * H
      pill(ctx, o.text, x, y, {
        font: `700 ${Math.round(44 * s)}px ${FONT_STACK}`,
        color: o.color ?? '#ffffff',
        bg: o.background ?? 'rgba(255,122,26,0.92)',
        paddingX: 34 * s,
        paddingY: 16 * s,
      })
    } else if (o.type === 'stepBanner') {
      const y = ((o.yPercent ?? 88) / 100) * H
      const cx = W / 2
      // combined pill: STEP badge + text
      const font = `700 ${Math.round(40 * s)}px ${FONT_STACK}`
      ctx.font = font
      const stepText = `STEP ${o.step}`
      const stepW = ctx.measureText(stepText).width + 44 * s
      const textW = ctx.measureText(o.text).width + 40 * s
      const totalW = stepW + textW + 8 * s
      const x0 = cx - totalW / 2

      ctx.fillStyle = 'rgba(16,16,20,0.88)'
      roundRect(ctx, x0, y - 34 * s, totalW, 68 * s, 20 * s)
      ctx.fill()

      ctx.fillStyle = '#ff7a1a'
      roundRect(ctx, x0, y - 34 * s, stepW, 68 * s, 20 * s)
      ctx.fill()
      // square off the badge's right edge
      ctx.fillStyle = 'rgba(16,16,20,0.88)'
      ctx.fillRect(x0 + stepW - 20 * s, y - 34 * s, 22 * s, 68 * s)

      ctx.fillStyle = '#17110a'
      ctx.textAlign = 'center'
      ctx.fillText(stepText, x0 + stepW / 2, y + 1)

      ctx.fillStyle = '#ffffff'
      ctx.fillText(o.text, x0 + stepW + textW / 2, y + 1)
    } else if (o.type === 'timer') {
      const y = ((o.yPercent ?? 8) / 100) * H
      const start = o.start ?? 0
      let value: number
      if (o.countUp === false) {
        value = Math.max(0, (o.to ?? duration) - (t - start))
      } else {
        value = (o.from ?? 0) + Math.max(0, t - start)
      }
      const text = `${o.label ? o.label + '  ' : ''}${formatTime(value)}`
      pill(ctx, text, W / 2, y, {
        font: `800 ${Math.round(46 * s)}px ${FONT_STACK}`,
        color: '#ffffff',
        bg: 'rgba(16,16,20,0.82)',
        paddingX: 30 * s,
        paddingY: 14 * s,
      })
    } else if (o.type === 'pointerArrow') {
      const from: [number, number] = o.from ?? [18, 72]
      let target: [number, number] | null = o.to ?? null
      if (!target && o.targetObjectId) {
        const obj = objects.get(o.targetObjectId)
        if (obj) {
          obj.getWorldPosition(_v)
          target = projectToPercent(_v, camera, W, H)
        }
      }
      if (!target) continue

      const fx = (from[0] / 100) * W
      const fy = (from[1] / 100) * H
      const tx = (target[0] / 100) * W
      const ty = (target[1] / 100) * H
      const color = o.color ?? '#ffd54a'

      // curved guide line
      const mx = (fx + tx) / 2
      const my = (fy + ty) / 2
      const dx = tx - fx
      const dy = ty - fy
      const nx = -dy * 0.18
      const ny = dx * 0.18
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(2, 6 * s)
      ctx.lineCap = 'round'
      ctx.setLineDash([14 * s, 10 * s])
      ctx.beginPath()
      ctx.moveTo(fx, fy)
      ctx.quadraticCurveTo(mx + nx, my + ny, tx, ty)
      ctx.stroke()
      ctx.setLineDash([])

      // arrowhead
      const ahx = tx - mx - nx
      const ahy = ty - my - ny
      const alen = Math.hypot(ahx, ahy) || 1
      const ux = ahx / alen
      const uy = ahy / alen
      const size = 26 * s
      ctx.fillStyle = color
      ctx.beginPath()
      ctx.moveTo(tx, ty)
      ctx.lineTo(tx - ux * size - uy * size * 0.55, ty - uy * size + ux * size * 0.55)
      ctx.lineTo(tx - ux * size + uy * size * 0.55, ty - uy * size - ux * size * 0.55)
      ctx.closePath()
      ctx.fill()

      // target ring
      ctx.strokeStyle = color
      ctx.lineWidth = Math.max(2, 4 * s)
      ctx.beginPath()
      ctx.arc(tx, ty, 14 * s, 0, Math.PI * 2)
      ctx.stroke()

      if (o.text) {
        pill(ctx, o.text, fx, fy, {
          font: `700 ${Math.round(34 * s)}px ${FONT_STACK}`,
          color: '#17110a',
          bg: color,
          paddingX: 24 * s,
          paddingY: 12 * s,
        })
      }
    }
  }

  /* ---------- captions (safe lower-middle band) ---------- */
  const captions = doc.captions
  if (captions?.words?.length) {
    const active = captions.words.find((w) => t >= w.start && t < w.end)
    if (active) {
      const style = captions.style ?? {}
      const y = ((style.yPercent ?? 78) / 100) * H
      const fontSize = Math.round((style.fontSize ?? 64) * s)
      const highlight = style.highlightColor ?? '#ffd54a'
      ctx.font = `800 ${fontSize}px ${FONT_STACK}`
      ctx.textAlign = 'center'

      // soft dark band behind the caption for readability
      const tw = ctx.measureText(active.text).width
      ctx.fillStyle = 'rgba(8,8,12,0.6)'
      roundRect(ctx, W / 2 - tw / 2 - 36 * s, y - fontSize * 0.72, tw + 72 * s, fontSize * 1.44, 22 * s)
      ctx.fill()

      // subtle outline then highlighted text
      ctx.lineWidth = Math.max(2, fontSize * 0.09)
      ctx.strokeStyle = 'rgba(0,0,0,0.85)'
      ctx.strokeText(active.text, W / 2, y)
      ctx.fillStyle = highlight
      ctx.fillText(active.text, W / 2, y)
    }
  }

  ctx.restore()
}
