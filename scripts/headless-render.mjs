#!/usr/bin/env node
/**
 * headless-render.mjs — render scene.json → mp4/webm/mp4+pngs/contact-sheet
 * without a GUI, via Playwright + window.StudioAPI (WebCodecs path in Chromium).
 *
 * Node 18+ compatible (playwright 1.61.x). Browser resolution order:
 *   --chromium <path>  >  PLAYWRIGHT_CHROMIUM_PATH  >  playwright's chromium
 *   >  $CHROME_BIN > /usr/bin/{chromium,google-chrome,...} (system fallback)
 *
 * Modes:
 *   node scripts/headless-render.mjs scene.json out.mp4 --duration 6 --fps 30
 *   node scripts/headless-render.mjs scene.json out.mp4 --sheet 0,1.5,3,4.5
 *   node scripts/headless-render.mjs scene.json out.png  --sheet-count 12 --cols 4
 *   node scripts/headless-render.mjs scene.json out.mp4 --audio  # mux scene.audio via ffmpeg
 *
 * Offline sandboxes that block http://127.0.0.1 can pass --inline: the page is
 * built with document.write()/setContent() and every module is served as a
 * base64 data: URL, so no local HTTP server is ever needed.
 */
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { chromium } from 'playwright'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const ROOT = path.resolve(__dirname, '..')
const DIST = path.join(ROOT, 'dist')
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.glb': 'model/gltf-binary',
  '.hdr': 'application/octet-stream',
  '.wasm': 'application/wasm',
}

function die(msg) {
  console.error(`\x1b[31m✗ ${msg}\x1b[0m`)
  process.exit(1)
}

function usage() {
  console.log(`Usage:
  node scripts/headless-render.mjs <scene.json> <out.mp4|out.webm|out.png>
      [--duration <s>] [--fps <n>] [--width <px>] [--height <px>]
      [--chromium <path>] [--no-sandbox] [--headful] [--inline]
      [--audio] [--keep-temp]

  node scripts/headless-render.mjs <scene.json> <contact-sheet.png>
      --sheet <t1,t2,...>            render ONLY these timestamps (labels = seconds)
      --sheet-count <n> [--cols <n>] evenly spaced n frames (default 12, cols auto ≤4)
      [--cell-width <px>]            per-cell width (default 320)

Env: PLAYWRIGHT_CHROMIUM_PATH, CHROME_BIN, CHROMIUM_PATH — browser overrides.`)
}

/* ------------------------------------------------------------------ */
/* arg parsing                                                         */
/* ------------------------------------------------------------------ */

const argv = process.argv.slice(2)
if (argv.includes('--help') || argv.includes('-h') || argv.length < 2) {
  usage()
  process.exit(argv.includes('--help') || argv.includes('-h') ? 0 : 1)
}

const [scenePath, outPath] = argv
const flags = {}
for (let i = 2; i < argv.length; i++) {
  const a = argv[i]
  if (!a.startsWith('--')) continue
  const next = argv[i + 1]
  if (next && !next.startsWith('--')) {
    flags[a.slice(2)] = next
    i++
  } else {
    flags[a.slice(2)] = true
  }
}

const inline = !!flags.inline
const wantAudioMux = !!flags.audio
const sheetSpec = flags.sheet ? String(flags.sheet) : null
const sheetCount = flags['sheet-count'] ? Number(flags['sheet-count']) : null
const isSheet = sheetSpec !== null || sheetCount !== null
const cols = flags.cols ? Number(flags.cols) : undefined
const cellWidth = flags['cell-width'] ? Number(flags['cell-width']) : 320

const ext = path.extname(outPath).toLowerCase()
if (!isSheet && !['.mp4', '.webm', '.png', '.jpg'].includes(ext)) {
  die(`Unsupported output extension "${ext}" — use .mp4, .webm, .png (or --sheet).`)
}
if (isSheet && !['.png', '.jpg'].includes(ext)) {
  die(`Contact sheet must be .png (got "${ext}").`)
}

/* ------------------------------------------------------------------ */
/* scene loading (embed + resolve local models/audio)                  */
/* ------------------------------------------------------------------ */

function toDataUrl(filePath) {
  const mime = MIME[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream'
  return `data:${mime};base64,${fs.readFileSync(filePath).toString('base64')}`
}

/**
 * Resolve scene.objects[].src (relative .glb/.gltf paths) to base64 data: URLs so
 * headless + --inline renders load local models. NOTE: only object srcs — audio
 * must stay as real filesystem paths so `ffmpeg -i` can open them.
 * Returns the number of resolved paths.
 */
function resolveObjectSrcs(scene, sceneDir) {
  let n = 0
  const fix = (v) => {
    if (typeof v !== 'string' || v.startsWith('data:') || /^https?:\/\//i.test(v)) return v
    const abs = path.resolve(sceneDir, v)
    if (fs.existsSync(abs)) {
      n++
      return toDataUrl(abs)
    }
    return v
  }
  if (Array.isArray(scene.objects)) {
    for (const o of scene.objects) if (o && typeof o.src === 'string') o.src = fix(o.src)
  }
  return n
}

/**
 * --inline: about:blank cannot fetch `./assets/...`, so preset models and the
 * clips they reference (animationSequence / composeClip / clip) are baked into
 * a data: URL map that characterEngine consults via window.__SBL_ASSET_URLS__.
 * Files resolve from dist/ first, then public/. Returns { map, count }.
 */
function buildPresetAssetOverrides(scene) {
  const map = {}
  let count = 0
  const add = (rel) => {
    if (map[rel] !== undefined) return
    const abs = [path.join(DIST, rel), path.join(ROOT, 'public', rel)].find((p) => fs.existsSync(p))
    if (abs) {
      map[rel] = toDataUrl(abs)
      count++
    }
  }
  const addClip = (preset, name) => {
    if (typeof name !== 'string' || !name) return
    const key = name.replace(/\.glb$/i, '')
    add(`assets/${preset}/animations/${key}.glb`)
    if (key !== key.toLowerCase()) add(`assets/${preset}/animations/${key.toLowerCase()}.glb`)
  }
  for (const o of Array.isArray(scene?.objects) ? scene.objects : []) {
    if (!o || typeof o.preset !== 'string' || !o.preset) continue
    add(`assets/${o.preset}/model.glb`)
    if (typeof o.clip === 'string') addClip(o.preset, o.clip)
    for (const e of Array.isArray(o.animationSequence) ? o.animationSequence : []) {
      if (e && typeof e.clip === 'string') addClip(o.preset, e.clip)
    }
    if (o.composeClip && typeof o.composeClip === 'object') {
      addClip(o.preset, o.composeClip.lower)
      addClip(o.preset, o.composeClip.upper)
    }
  }
  return { map, count }
}

/** Classic script (runs before the deferred module bundle) exposing the map. */
function presetAssetScript(map) {
  if (!map || Object.keys(map).length === 0) return ''
  return `<script>window.__SBL_ASSET_URLS__=${JSON.stringify(map)}</script>`
}

/** Insert a snippet right after <head> so it executes before module scripts. */
function injectIntoHead(html, snippet) {
  if (!snippet) return html
  return html.replace(/<head[^>]*>/, (m) => m + snippet)
}

/** Absolute on-disk paths (or URLs) for ffmpeg muxing — never data: URLs. */
function audioTracksForMux(scene, sceneDir) {
  return (scene.audio ?? [])
    .filter((t) => t && typeof t.src === 'string' && t.src.length > 0)
    .map((t) => {
      let src = t.src
      if (!/^(https?:|data:)/i.test(src)) src = path.resolve(sceneDir, src)
      return { ...t, src }
    })
    .filter((t) => /^https?:/i.test(t.src) || fs.existsSync(t.src))
}

if (!fs.existsSync(scenePath)) die(`Scene not found: ${scenePath}`)
if (!fs.existsSync(DIST)) die(`dist/ not built — run: npm run build`)

const sceneAbs = path.resolve(scenePath)
const sceneDir = path.dirname(sceneAbs)
const scene = JSON.parse(fs.readFileSync(sceneAbs, 'utf8'))

/* CLI flags override scene.settings; scene.settings wins over hardcoded defaults. */
const settings = isObjLike(scene.settings) ? scene.settings : {}
const width = Number(flags.width ?? settings.width ?? 1080)
const height = Number(flags.height ?? settings.height ?? 1920)
const fps = Number(flags.fps ?? settings.fps ?? 30)
const duration = Number(flags.duration ?? settings.duration ?? 6)
scene.settings = { ...settings, width, height, fps, duration }

const resolvedLocal = resolveObjectSrcs(scene, sceneDir)
const audioTracks = audioTracksForMux(scene, sceneDir)
const sceneJSON = JSON.stringify(scene)
console.log(`✔ scene: ${width}×${height} @ ${fps}fps, ${duration}s${resolvedLocal ? `, ${resolvedLocal} local model(s) → data:` : ''}${audioTracks.length ? `, ${audioTracks.length} audio track(s) for mux` : ''}`)

function isObjLike(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v)
}

/* ------------------------------------------------------------------ */
/* browser resolution                                                  */
/* ------------------------------------------------------------------ */

const CANDIDATES = [
  flags.chromium && path.resolve(String(flags.chromium)),
  process.env.PLAYWRIGHT_CHROMIUM_PATH && path.resolve(process.env.PLAYWRIGHT_CHROMIUM_PATH),
  process.env.CHROME_BIN && path.resolve(process.env.CHROME_BIN),
  process.env.CHROMIUM_PATH && path.resolve(process.env.CHROMIUM_PATH),
  '/usr/bin/chromium',
  '/usr/bin/chromium-browser',
  '/usr/bin/google-chrome',
  '/usr/bin/google-chrome-stable',
  '/opt/google/chrome/chrome',
  '/snap/bin/chromium',
].filter(Boolean)

async function resolveExecutable() {
  for (const p of CANDIDATES) {
    if (fs.existsSync(p)) return p
  }
  try {
    const p = chromium.executablePath()
    if (p && fs.existsSync(p)) return p
  } catch {
    /* not installed */
  }
  return null
}

/* ------------------------------------------------------------------ */
/* inline page (data: modules, no HTTP server)                         */
/* ------------------------------------------------------------------ */

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/'
function base64(str) {
  const bytes = new TextEncoder().encode(str)
  let out = ''
  for (let i = 0; i < bytes.length; i += 3) {
    const b0 = bytes[i]
    const b1 = i + 1 < bytes.length ? bytes[i + 1] : null
    const b2 = i + 2 < bytes.length ? bytes[i + 2] : null
    out += B64[b0 >> 2]
    out += B64[((b0 & 3) << 4) | (b1 === null ? 0 : b1 >> 4)]
    out += b1 === null ? '=' : B64[((b1 & 15) << 2) | (b2 === null ? 0 : b2 >> 6)]
    out += b2 === null ? '=' : B64[b2 & 63]
  }
  return out
}

const MIME_RE = new RegExp(`(?:href|src)="([^"]+)"|url\\((['"]?)([^)'"]+)\\2\\)`, 'g')

async function inlineBuild(index, base) {
  const cache = new Map() // url -> { code, deps: string[] }
  const load = async (url) => {
    if (cache.has(url)) return cache.get(url)
    let source
    if (url.startsWith('data:')) source = Buffer.from(url.slice(url.indexOf(',') + 1), 'base64').toString('utf8')
    else {
      const p = fileURLToPath(url)
      if (!fs.existsSync(p)) throw new Error(`inline build: missing module ${p}`)
      source = fs.readFileSync(p, 'utf8')
    }
    const deps = []
    const code = source.replace(
      /(from\s*|import\s*\(\s*|import\s+)(["'])([^"']+)\2/g,
      (whole, head, q, spec) => {
        if (/^(https?:|data:)/.test(spec)) return whole
        const dep = new URL(spec, url).href
        if (!/\.(m?js)(\?|$)/.test(dep) && !dep.startsWith('data:text/javascript')) return whole
        deps.push(dep)
        return `${head}${q}§${deps.length - 1}§${q}`
      },
    )
    const entry = { code, deps, url }
    cache.set(url, entry)
    for (const d of [...deps]) await load(d)
    return entry
  }
  const toDataUrl = (url) => {
    const entry = cache.get(url)
    if (!entry) return url
    let code = entry.code
    entry.deps.forEach((d, i) => {
      code = code.split(`§${i}§`).join(toDataUrl(d))
    })
    return `data:text/javascript;base64,${base64(code)}`
  }

  // rewrite index.html: css → data urls, module script src → data url, css url(...) → data urls
  // (vite emits `crossorigin` attrs — match href/src anywhere on the tag)
  let html = index.replace(/<link\s+rel="stylesheet"[^>]*href="([^"]+)"[^>]*>/g, (whole, href) => {
    const p = fileURLToPath(new URL(href, base))
    if (!fs.existsSync(p)) return whole
    const css = fs.readFileSync(p, 'utf8').replace(/url\((['"]?)([^)'"]+)\1\)/g, (w, q, u) => {
      if (/^(data:|https?:)/.test(u)) return w
      const asset = new URL(u, pathToFileURL(p).href)
      return `url(${q}${toDataUrl(asset.href)}${q})`
    })
    return `<style data-inlined="${path.basename(p)}">${css}</style>`
  })

  const srcMatch = html.match(/<script type="module"[^>]*src="([^"]+)"/)
  if (srcMatch) {
    const entryUrl = new URL(srcMatch[1], base).href
    await load(entryUrl)
    const dataUrl = toDataUrl(entryUrl)
    html = html.replace(srcMatch[0], `<script type="module" src="${dataUrl}"`)
  }
  return html
}

/* ------------------------------------------------------------------ */
/* HTTP fallback server                                                */
/* ------------------------------------------------------------------ */

function startServer() {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      const urlPath = decodeURIComponent((req.url ?? '/').split('?')[0])
      let p = path.normalize(path.join(DIST, urlPath === '/' ? 'index.html' : urlPath))
      if (!p.startsWith(DIST)) {
        res.writeHead(403).end()
        return
      }
      if (fs.existsSync(p) && fs.statSync(p).isDirectory()) p = path.join(p, 'index.html')
      if (!fs.existsSync(p)) {
        res.writeHead(404, { 'content-type': 'text/plain' }).end('not found')
        return
      }
      res.writeHead(200, { 'content-type': MIME[path.extname(p).toLowerCase()] ?? 'application/octet-stream' })
      res.end(fs.readFileSync(p))
    })
    server.listen(0, '127.0.0.1', () => resolve(server))
  })
}

/* ------------------------------------------------------------------ */
/* ffmpeg helpers                                                      */
/* ------------------------------------------------------------------ */

function findFfmpeg() {
  const local = path.join(ROOT, 'node_modules', '.bin', process.platform === 'win32' ? 'ffmpeg.cmd' : 'ffmpeg')
  if (fs.existsSync(local)) return local
  return 'ffmpeg'
}

function run(cmd, args) {
  return new Promise((resolve) => {
    const p = spawn(cmd, args, { stdio: ['ignore', 'ignore', 'pipe'] })
    let err = ''
    p.stderr.on('data', (d) => (err += d))
    p.on('error', (e) => resolve({ ok: false, code: -1, err: e.message }))
    p.on('close', (code) => resolve({ ok: code === 0, code, err }))
  })
}

async function muxAudio(videoPath, audioTracks, outPath) {
  const ffmpeg = findFfmpeg()
  const inputs = ['-i', videoPath]
  const filters = []
  const bases = []
  audioTracks.forEach((t, i) => {
    inputs.push('-i', t.src)
    const delayMs = Math.max(0, Math.round((t.start ?? 0) * 1000))
    const vol = t.volume ?? 1
    filters.push(`[${i + 1}:a]volume=${vol},adelay=${delayMs}|${delayMs}[a${i}]`)
    bases.push(`[a${i}]`)
  })
  let mapLabel
  if (bases.length === 1) {
    mapLabel = bases[0]
  } else {
    filters.push(`${bases.join('')}amix=inputs=${bases.length}:normalize=0[aout]`)
    mapLabel = '[aout]'
  }
  const args = [
    ...inputs,
    '-filter_complex',
    filters.join(';'),
    '-map',
    '0:v',
    '-map',
    mapLabel,
    '-c:v',
    'copy',
    '-c:a',
    'aac',
    '-b:a',
    '192k',
    '-shortest',
    '-movflags',
    '+faststart',
    '-y',
    outPath,
  ]
  const r = await run(ffmpeg, args)
  if (!r.ok) throw new Error(`ffmpeg audio mux failed (code ${r.code}): ${r.err.split('\n').slice(-8).join('\n')}`)
}

/* ------------------------------------------------------------------ */
/* main                                                                */
/* ------------------------------------------------------------------ */

// debug hook: SBL_DUMP_INLINE=1 writes the data:-URL page and exits (no browser needed)
if (process.env.SBL_DUMP_INLINE) {
  let html = await inlineBuild(fs.readFileSync(path.join(DIST, 'index.html'), 'utf8'), pathToFileURL(DIST + path.sep).href)
  const presets = buildPresetAssetOverrides(scene)
  html = injectIntoHead(html, presetAssetScript(presets.map))
  const out = path.join(os.tmpdir(), 'sbl-inline-test.html')
  fs.writeFileSync(out, html)
  const leftover = html.match(/(?:src|href)="(?!data:)[^"]*assets[^"]*"/g) ?? []
  console.log(`inline page: ${out} (${(html.length / 1024).toFixed(0)} KiB)`)
  console.log(presets.count > 0 ? `✔ ${presets.count} preset asset(s) baked into window.__SBL_ASSET_URLS__` : '✔ no preset assets in scene')
  console.log(leftover.length ? `LEFTOVER asset refs: ${leftover.join(', ')}` : '✔ no leftover /assets/ refs — all data:')
  process.exit(leftover.length ? 1 : 0)
}

const executablePath = await resolveExecutable()

async function launchBrowser() {
  if (!executablePath) {
    die(
      [
        'No Chromium/Chrome browser available for headless render.',
        '',
        'Fix with ONE of:',
        '  npx playwright install chromium            # download Playwright build (recommended)',
        '  export PLAYWRIGHT_CHROMIUM_PATH=/path/to/chrome',
        '  export CHROME_BIN=/path/to/google-chrome',
        '  node scripts/headless-render.mjs ... --chromium /path/to/chrome',
        '',
        'Detected Node ' + process.version + ' (requires Node 18+; playwright pinned to 1.61.x).',
      ].join('\n'),
    )
  }
  const args = ['--disable-dev-shm-usage']
  if (flags['no-sandbox']) args.push('--no-sandbox')
  return chromium.launch({ headless: !flags.headful, executablePath, args })
}

const server = inline ? null : await startServer()
const port = server ? server.address().port : 0
const base = inline ? null : `http://127.0.0.1:${port}/`

let browser
let context
try {
  browser = await launchBrowser()
  context = await browser.newContext({
    viewport: { width, height },
    deviceScaleFactor: 1,
    // (no recordVideo: renders are frame-stepped through StudioAPI, not screen-captured)
  })
  const page = await context.newPage()
  page.on('pageerror', (e) => console.error('  page error:', e.message))
  page.on('console', (m) => {
    if (m.type() === 'error') console.error('  console:', m.text())
  })

  if (inline) {
    let html = await inlineBuild(fs.readFileSync(path.join(DIST, 'index.html'), 'utf8'), pathToFileURL(DIST + path.sep).href)
    const presets = buildPresetAssetOverrides(scene)
    html = injectIntoHead(html, presetAssetScript(presets.map))
    if (presets.count > 0) console.log(`✔ ${presets.count} preset asset(s) → data: URLs (inline)`)
    await page.setContent(html, { waitUntil: 'load' })
  } else {
    await page.goto(base, { waitUntil: 'load' })
  }

  await page.waitForFunction(() => typeof window !== 'undefined' && window.StudioAPI, null, { timeout: 30000 })
  await page.waitForFunction(() => window.StudioAPI && window.StudioAPI.ready, null, { timeout: 30000 })
  console.log(`✔ StudioAPI ready (browser: ${executablePath}${inline ? ', inline mode' : ''})`)
  if (resolvedLocal > 0) console.log(`✔ resolved ${resolvedLocal} local model/audio path(s) → data: URLs`)

  if (isSheet) {
    /* ---------------- contact sheet (fast QA) ---------------- */
    const times =
      sheetSpec !== null
        ? sheetSpec.split(',').map((s) => Number(s.trim()))
        : Array.from({ length: sheetCount ?? 12 }, (_, i) => ((sheetCount ?? 12) === 1 ? 0 : (duration * i) / ((sheetCount ?? 12) - 1)))
    if (times.some((t) => Number.isNaN(t))) die('--sheet expects comma-separated seconds, e.g. --sheet 0,1.5,3')

    const t0 = Date.now()
    const result = await page.evaluate(
      async ({ scene, times, cols, cellWidth }) => {
        const api = window.StudioAPI
        api.loadScene(scene)
        return await api.renderContactSheet({ times, cols, cellWidth })
      },
      { scene: JSON.parse(sceneJSON), times, cols, cellWidth },
    )
    if (!result || !result.ok) die(`contact sheet failed: ${result && result.error}`)
    const ms = Date.now() - t0
    fs.writeFileSync(outPath, Buffer.from(result.base64, 'base64'))
    const fpsEff = result.times.length / (duration || 1)
    console.log(`✔ contact sheet ${result.width}×${result.height} → ${outPath}  (${result.times.length} frames, ${ms} ms,≈ ${fpsEff.toFixed(1)}× realtime)`)
    console.log(`  frames at: ${result.times.map((t) => t.toFixed(2) + 's').join(', ')}`)
  } else {
    /* ---------------- full video render ---------------- */
    const t0 = Date.now()
    const result = await page.evaluate(
      async ({ scene, width, height, fps, duration }) => {
        const api = window.StudioAPI
        api.loadScene(scene)
        return await api.renderVideoSerialized({ width, height, fps, duration })
      },
      { scene: JSON.parse(sceneJSON), width, height, fps, duration },
    )
    if (!result || !result.ok) die(`render failed: ${result && result.error}`)
    const ms = Date.now() - t0
    let b64 = result.base64 || ''
    let frames = result.frames
    let codec = result.codec
    const bytes = Math.floor((b64.length * 3) / 4)
    const bitrate = Math.round((bytes * 8) / duration)

    /* MediaRecorder fallback is wall-clock paced → retime to exact fps/duration. */
    let retimed = false
    if (result.fallback) {
      const tmpRaw = outPath + '.raw' + ext
      fs.writeFileSync(tmpRaw, Buffer.from(b64, 'base64'))
      const tmpOut = outPath + '.retimed' + ext
      const vf = `setpts=N/(${fps}*TB)`
      const r = await run(findFfmpeg(), [
        '-i', tmpRaw, '-vf', vf, '-r', String(fps),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-y', tmpOut,
      ])
      if (r.ok && fs.existsSync(tmpOut) && fs.statSync(tmpOut).size > 0) {
        fs.rmSync(tmpRaw, { force: true })
        b64 = fs.readFileSync(tmpOut).toString('base64')
        fs.rmSync(tmpOut, { force: true })
        frames = Math.round(duration * fps)
        codec = 'h264 (retimed from MediaRecorder)'
        retimed = true
        console.log('✔ ffmpeg re-timed fallback output to exact fps/duration (libx264 yuv420p)')
      } else {
        fs.rmSync(tmpOut, { force: true })
        console.warn(`⚠ ffmpeg retime unavailable/failed (${r.code}) — output keeps wall-clock pacing: ${String(r.err).split('\n')[0]}`)
      }
    }

    let finalPath = outPath
    if (wantAudioMux && ext === '.mp4' && audioTracks.length > 0) {
      const tmp = outPath + '.noaudio' + ext
      fs.writeFileSync(tmp, Buffer.from(b64, 'base64'))
      try {
        await muxAudio(tmp, audioTracks, outPath)
        fs.rmSync(tmp, { force: true })
        console.log(`✔ ffmpeg muxed ${audioTracks.length} audio track(s) → ${outPath}`)
      } catch (e) {
        fs.renameSync(tmp, outPath)
        console.warn(`⚠ audio mux failed, kept silent video: ${e.message}`)
        finalPath = outPath
      }
    } else {
      fs.writeFileSync(outPath, Buffer.from(b64, 'base64'))
    }

    console.log(`✔ rendered ${duration}s @ ${fps}fps (${frames} frames) in ${ms} ms ≈ ${((duration * 1000) / ms).toFixed(1)}× realtime`)
    console.log(`  ${width}×${height}  ${codec}  ${(bytes / 1024).toFixed(0)} KiB  ~${(bitrate / 1000).toFixed(0)} kbps${result.fallback ? (retimed ? '  [MediaRecorder → retimed]' : '  [MediaRecorder fallback]') : ''}`)
    console.log(`  → ${finalPath}`)
    if (frames !== Math.round(duration * fps)) {
      console.warn(`⚠ frame count ${frames} ≠ expected ${Math.round(duration * fps)} — investigate!`)
    } else {
      console.log(`  frame count exact: ${frames} = round(${duration}s × ${fps}fps)`)
    }
  }

  await context.close()
  await browser.close()
} catch (e) {
  if (browser) await browser.close().catch(() => undefined)
  if (e && /Target closed|crashed|Protocol error/i.test(String(e.message)) && !inline && server) {
    // common when sandbox blocks 127.0.0.1 → suggest inline
    console.error(String(e.message))
    die('Render failed mid-run — if this sandbox blocks localhost, retry with --inline (no HTTP server).')
  }
  die(String(e && e.message ? e.message : e))
} finally {
  if (server) server.close()
}
